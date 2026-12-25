//! A take, its proof and the decision all use the store's serialized writer.
use crate::{
    Audit, Request, Response, Store, StoreError as Error, Write,
    submit::{Artifact, request, string},
    write::{IdTable, timestamp},
};
use deliver_core::{
    flow::{DECIDE, Flow, PERSON, ReportedFlag, Step, is_name},
    types::TaskState,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use time::{Duration, OffsetDateTime, format_description::well_known::Rfc3339};

pub(crate) fn task_flags(
    db: &rusqlite::Connection,
    id: &str,
) -> Result<Option<Vec<ReportedFlag>>, Error> {
    let (raw, body): (Option<String>, Option<String>) = db.query_row(
        "SELECT t.flags_json,f.body_json FROM tasks t LEFT JOIN flows f ON t.flow_id=f.id AND t.project_id=f.project_id WHERE t.id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let Some(raw) = raw else { return Ok(None) };
    let flow: Flow =
        serde_json::from_str(&body.ok_or(Error::InvalidData)?).map_err(|_| Error::InvalidData)?;
    let value = serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?;
    flow.report(&value).map(Some).ok_or(Error::InvalidData)
}

struct Candidate {
    id: String,
    key: String,
    flow_id: String,
    flow: Flow,
    name: String,
    tries: BTreeMap<String, u32>,
    state: TaskState,
}
impl Candidate {
    fn step(&self) -> &Step {
        &self.flow.steps[&self.name]
    }
    fn used(&self) -> u32 {
        self.tries.get(&self.name).copied().unwrap_or(0)
    }
}
struct Lease {
    task: Candidate,
    number: u32,
    taken: String,
    until: String,
}
fn deadline(step: &Step, taken: &str, now: &str) -> Result<String, Error> {
    fn plus(t: &str, minutes: u32) -> Result<OffsetDateTime, Error> {
        OffsetDateTime::parse(t, &Rfc3339)
            .map_err(|_| Error::InvalidData)?
            .checked_add(Duration::minutes(minutes.into()))
            .ok_or(Error::InvalidData)
    }
    let limit = plus(taken, step.minutes)?;
    Ok(timestamp(if step.run.is_some() {
        limit.min(plus(now, 1)?)
    } else {
        limit
    }))
}
impl Store {
    /// Take one available step or list the reasons for waiting.
    pub fn next(&self, audit: Audit<'_>, slug: &str, can: &[&str]) -> Result<Response, Error> {
        if can.len() > 40 || !can.iter().all(|s| is_name(s)) {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/next",
                path: json!({"slug":slug}),
                body: json!({"can":can}),
            },
            |w| {
                w.sweep()?;
                w.choose(can)
            },
        )
    }
    pub fn beat(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        take: &str,
        says: Option<&str>,
    ) -> Result<Response, Error> {
        let req = request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/beat",
            &json!({"take":take,"says":says}),
            &["take", "says"],
        )?;
        self.write(req, |w| {
            let lease = w.lease(key, take)?;
            if says.is_some_and(|s| s.chars().count() > 200) {
                return Err(Error::Validation);
            }
            let until = if lease.task.step().run.is_some() {
                deadline(lease.task.step(), &lease.taken, &w.now)?
            } else {
                lease.until
            };
            w.db.execute(
                "UPDATE task_steps SET progress=?,progress_at=?,until=? WHERE lease_token=?",
                params![says, w.now, until, take],
            )?;
            Ok(json!({"task_key":key,"until":until}))
        })
    }
    /// Body: take, answer, optional note, flag report and optional artifact with the
    /// artifact_uri, artifact_hash and artifact_text fields of submit_artifact.
    pub fn done(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        body: &Value,
    ) -> Result<Response, Error> {
        let req = request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/done",
            body,
            &["take", "answer", "note", "artifact", "flags"],
        )?;
        self.write(req, |w| {
            let take = body["take"].as_str().ok_or(Error::TakenByOther)?;
            let lease = w.lease(key, take)?;
            w.finish_step(lease, body)
        })
    }
}

impl Write<'_> {
    pub(crate) fn stop_step(&self, id: &str) -> Result<(), Error> {
        self.db.execute("UPDATE task_steps SET answer=':stopped',ended_at=? WHERE task_id=? AND ended_at IS NULL",params![self.now,id])?;
        Ok(())
    }
    pub(crate) fn reset_steps(&self, id: &str) -> Result<(), Error> {
        self.db.execute("UPDATE tasks SET step=(SELECT json_extract(body_json,'$.start') FROM flows WHERE id=tasks.flow_id),step_tries_json='{}' WHERE id=? AND flow_id IS NOT NULL",[id])?;
        Ok(())
    }
    fn candidate(&self, key: &str) -> Result<Candidate, Error> {
        let mut stmt = self.db.prepare_cached(
            "SELECT t.id,t.state,f.id,f.body_json,t.step,t.step_tries_json
             FROM tasks t JOIN flows f ON f.project_id=t.project_id AND f.id=coalesce(t.flow_id,
             (SELECT id FROM flows WHERE project_id=t.project_id ORDER BY version DESC LIMIT 1))
             WHERE t.project_id=? AND t.task_key=?",
        )?;
        let mut rows = stmt.query(params![self.project_id, key])?;
        let row = rows.next()?.ok_or(Error::InvalidData)?;
        let raw: String = row.get(3)?;
        let body = serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?;
        let flow = Flow::parse(&body).map_err(|_| Error::InvalidData)?;
        let name = row
            .get::<_, Option<String>>(4)?
            .unwrap_or_else(|| flow.start.clone());
        if !flow.steps.contains_key(&name) {
            return Err(Error::InvalidData);
        }
        Ok(Candidate {
            id: row.get(0)?,
            key: key.to_owned(),
            state: row
                .get::<_, String>(1)?
                .parse()
                .map_err(|_| Error::InvalidData)?,
            flow_id: row.get(2)?,
            flow,
            name,
            tries: serde_json::from_str(&row.get::<_, String>(5)?)
                .map_err(|_| Error::InvalidData)?,
        })
    }
    fn lease(&self, key: &str, take: &str) -> Result<Lease, Error> {
        let (answer, until, taken, number) = self
            .db
            .query_row(
                "SELECT s.answer,s.until,s.taken_at,s.try FROM task_steps s
             JOIN tasks t ON t.id=s.task_id AND t.project_id=s.project_id
             WHERE s.project_id=? AND t.task_key=? AND s.lease_token=? AND s.taken_by=?",
                params![self.project_id, key, take, self.audit.actor],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, String>(1)?,
                        r.get(2)?,
                        r.get(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or(Error::TakenByOther)?;
        match answer.as_deref() {
            Some(":timeout") => return Err(Error::TimeIsUp),
            Some(_) => return Err(Error::TakenByOther),
            None if until <= self.now => return Err(Error::TimeIsUp),
            _ => {}
        }
        Ok(Lease {
            task: self.candidate(key)?,
            number,
            taken,
            until,
        })
    }
    fn sweep(&self) -> Result<(), Error> {
        let mut stmt = self.db.prepare(
            "SELECT t.task_key,s.id,s.step,s.try,s.taken_by FROM task_steps s
             JOIN tasks t ON t.id=s.task_id AND t.project_id=s.project_id
             WHERE s.project_id=? AND s.ended_at IS NULL AND s.until<=? ORDER BY s.id",
        )?;
        let expired = stmt
            .query_map(params![self.project_id, self.now], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, u32>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (key, id, step, n, name) in expired {
            self.db.execute(
                "UPDATE task_steps SET ended_at=?,answer=':timeout' WHERE id=?",
                params![self.now, id],
            )?;
            self.event(
                "step.timeout",
                &key,
                &json!({"task_key":key,"step":step,"try":n,"name":name}),
            )?;
            self.check_tries(&self.candidate(&key)?)?;
        }
        Ok(())
    }
    fn check_tries(&self, t: &Candidate) -> Result<(), Error> {
        if t.used() < t.step().tries() {
            return Ok(());
        }
        let note=self.db.query_row("SELECT substr(note,1,500) FROM task_steps WHERE task_id=? AND note IS NOT NULL ORDER BY id DESC LIMIT 1",[&t.id],|r|r.get::<_,String>(0)).optional()?.unwrap_or_default();
        self.set_task_state(&t.id, TaskState::NeedsAttention)?;
        self.open_attention(
            &t.id,
            &t.key,
            vec![json!({"code":"TRIES_USED","detail":format!("{}: {}",t.name,note)})],
        )?;
        Ok(())
    }
    fn choose(&self, can: &[&str]) -> Result<Value, Error> {
        let mut stmt=self.db.prepare(
            "SELECT task_key,EXISTS(SELECT 1 FROM task_steps WHERE task_id=t.id AND ended_at IS NULL)
             FROM tasks t WHERE project_id=? AND NOT spec_drift_flag AND
             ((state='DISPATCHED' AND EXISTS(SELECT 1 FROM flows WHERE project_id=t.project_id)) OR
             (flow_id IS NOT NULL AND state IN ('IN_PROGRESS','SUBMITTED','EVALUATING'))) ORDER BY t.id")?;
        let tasks = stmt
            .query_map([&self.project_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut waiting = vec![];
        let mut first = None;
        for (key, held) in tasks {
            let t = self.candidate(&key)?;
            if t.state == TaskState::Dispatched && !self.can_claim(&key)? {
                continue;
            }
            let mut stmt = self.db.prepare_cached(
                "SELECT step,taken_by=?,answer FROM task_steps WHERE task_id=? ORDER BY id DESC",
            )?;
            let history = stmt
                .query_map(params![self.audit.actor, t.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, bool>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let p = t.flow.participation(
                t.step(),
                history
                    .iter()
                    .map(|(s, m, a)| (s.as_str(), *m, a.as_deref())),
            );
            let reason = if held {
                "WITH_SOMEBODY"
            } else if p.excluded {
                "SAME_NAME"
            } else if !t.step().can_run(can) {
                "CANNOT_RUN"
            } else {
                if p.worker {
                    return self.take_step(t);
                }
                first.get_or_insert(t);
                continue;
            };
            waiting.push(json!({"task_key":key,"step":t.name,"reason":reason}));
        }
        match first {
            Some(t) => self.take_step(t),
            None => Ok(json!({"task_key":null,"waiting":waiting})),
        }
    }
    fn take_step(&self, mut t: Candidate) -> Result<Value, Error> {
        let n = t.used() + 1;
        t.tries.insert(t.name.clone(), n);
        let step = t.step();
        let until = deadline(step, &self.now, &self.now)?;
        let actor = self.audit.actor;
        let token = self
            .db
            .query_row("SELECT lower(hex(randomblob(16)))", [], |r| {
                r.get::<_, String>(0)
            })?;
        self.db.execute(
            "UPDATE tasks SET flow_id=?,step=?,step_tries_json=?,updated_at=?,
             claimed_by=CASE WHEN state IN ('DISPATCHED','IN_PROGRESS') THEN ? ELSE claimed_by END,
             state=CASE WHEN state='DISPATCHED' THEN 'IN_PROGRESS' ELSE state END WHERE id=?",
            params![
                t.flow_id,
                t.name,
                json!(t.tries).to_string(),
                self.now,
                actor,
                t.id
            ],
        )?;
        if t.state == TaskState::Dispatched {
            self.event("task.claimed", &t.key, &json!({"task_key":t.key}))?;
        }
        self.db.execute("INSERT INTO task_steps(id,project_id,task_id,step,try,taken_by,lease_token,taken_at,until) VALUES(?,?,?,?,?,?,?,?,?)",params![self.next_id(IdTable::Steps)?,self.project_id,t.id,t.name,n,actor,token,self.now,until])?;
        self.event(
            "step.taken",
            &t.key,
            &json!({"task_key":t.key,"step":t.name,"try":n,"name":actor,"until":until}),
        )?;
        let mut data = self.details(&t.id)?;
        data["step"] = json!(t.name);
        data["do"] = json!(step.text);
        data["run"] = json!(step.run);
        data["try"] = json!(n);
        data["tries"] = json!(step.tries());
        data["minutes"] = json!(step.minutes);
        data["until"] = json!(until);
        data["take"] = json!(token);
        data["flags"] = json!(task_flags(self.db, &t.id)?);
        if step.flags {
            data["allowed_flags"] = json!(
                t.flow
                    .flags
                    .iter()
                    .map(|(name, f)| (name, &f.means))
                    .collect::<BTreeMap<_, _>>()
            );
        }
        data["makes"] = json!(step.makes.is_some());
        data["answers"] = json!(step.next.keys().collect::<Vec<_>>());
        Ok(data)
    }
    fn details(&self, id: &str) -> Result<Value, Error> {
        let raw:String=self.db.query_row(
            "SELECT json_object('task_key',t.task_key,'title',t.title,'description',t.description,'state',t.state,
             'spec',json_object('spec_key',s.spec_key,'title',s.title,'rev',v.rev,'content',v.content),
             'artifact',CASE WHEN t.artifact_hash IS NOT NULL THEN json_object('uri',t.artifact_uri,'hash',t.artifact_hash) END,
             'criteria',(SELECT json_group_array(json_object('ac_key',c.ac_key,'kind',c.kind,'description',c.description) ORDER BY c.id)
             FROM task_criteria tc JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id WHERE tc.task_id=t.id),
             'notes',(SELECT json_group_array(json_object('step',step,'name',name,'answer',ltrim(answer,':'),'note',note,'time',at) ORDER BY at,id)
             FROM (SELECT * FROM (SELECT step,taken_by AS name,answer,note,ended_at AS at,id FROM task_steps WHERE task_id=?1 AND ended_at IS NOT NULL ORDER BY id DESC LIMIT 20)
             UNION ALL SELECT NULL,resolved_by,decision,comment,resolved_at,id FROM attention_items WHERE task_id=?1 AND decision='REQUEST_REVISION' AND comment IS NOT NULL)))
             FROM tasks t JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id JOIN spec_revisions v ON v.id=t.spec_rev_id AND v.spec_id=s.id AND v.project_id=t.project_id WHERE t.id=?1",
            [id],|r|r.get(0),
        )?;
        serde_json::from_str(&raw).map_err(|_| Error::InvalidData)
    }
    fn finish_step(&self, lease: Lease, body: &Value) -> Result<Value, Error> {
        let mut t = lease.task;
        let step = t.step();
        let answer = body["answer"].as_str().ok_or(Error::AnswerNotAllowed)?;
        let (target, result) = step
            .outcome(&t.name, answer)
            .ok_or(Error::AnswerNotAllowed)?;
        let report = body.get("flags");
        if report.is_some() != (result && step.flags) {
            return Err(Error::InvalidFlags);
        }
        let flags = report
            .map(|raw| t.flow.report(raw).ok_or(Error::InvalidFlags))
            .transpose()?;
        let note = string(body, "note", 4000)?;
        let artifact = body.get("artifact");
        if artifact.is_some() != (result && step.makes.is_some()) {
            return Err(Error::Validation);
        }
        if let Some(a) = artifact {
            if a.as_object().is_none_or(|m| {
                m.keys().any(|k| {
                    !matches!(
                        k.as_str(),
                        "artifact_uri" | "artifact_hash" | "artifact_text"
                    )
                })
            }) {
                return Err(Error::Validation);
            }
            self.submit(&self.proof_task(&t.key)?, &t.key, Artifact::parse(a)?)?;
        }
        if let Some(raw) = report {
            self.db.execute(
                "UPDATE tasks SET flags_json=? WHERE id=?",
                params![raw.to_string(), t.id],
            )?;
        }
        let mut target = target;
        if t.flow.steps.get(target).is_some_and(|s| s.when.is_some()) {
            let found: Option<bool> = self.db.query_row(
                "SELECT json_array_length(flags_json)>0 FROM tasks WHERE id=?",
                [&t.id],
                |r| r.get(0),
            )?;
            if !found.ok_or(Error::InvalidData)? {
                while let Some(otherwise) = t
                    .flow
                    .steps
                    .get(target)
                    .and_then(|s| s.otherwise.as_deref())
                {
                    target = otherwise;
                }
            }
        }
        if result && !step.proves.is_empty() {
            self.prove(&t.key, step, answer, note)?;
        }
        self.db.execute(
            "UPDATE task_steps SET answer=?,note=?,ended_at=? WHERE task_id=? AND ended_at IS NULL",
            params![answer, note, self.now, t.id],
        )?;
        let mut event = json!({"task_key":t.key,"step":t.name,"try":lease.number,"name":self.audit.actor,"answer":answer});
        if let Some(flags) = flags {
            event["flags"] = json!(flags.iter().map(|f| &f.name).collect::<Vec<_>>());
        }
        let mut data = json!({"task_key":t.key});
        if target == PERSON {
            let note = note
                .filter(|s| !s.trim().is_empty())
                .ok_or(Error::Validation)?;
            let task = self.proof_task(&t.key)?;
            data["attention_key"] = json!(self.ambiguity(&task, &t.key, note)?);
        } else {
            self.db.execute(
                "UPDATE tasks SET step=?,updated_at=? WHERE id=?",
                params![target, self.now, t.id],
            )?;
            if target == DECIDE {
                data = self.decide(&t.key)?;
                data.as_object_mut()
                    .ok_or(Error::InvalidData)?
                    .remove("task_state");
                data["task_key"] = json!(t.key);
            } else {
                t.name = target.to_owned();
                if t.step().makes.is_some() {
                    self.set_task_state(&t.id, TaskState::InProgress)?;
                }
                self.check_tries(&t)?;
            }
        }
        self.event("step.ended", &t.key, &event)?;
        data["state"] = json!(self.proof_task(&t.key)?.snapshot.state);
        Ok(data)
    }
    fn prove(&self, key: &str, step: &Step, answer: &str, note: Option<&str>) -> Result<(), Error> {
        let task = self.evidence(key)?;
        let status = if step.good.as_deref() == Some(answer) {
            "PASS"
        } else {
            "FAIL"
        };
        let mut submitted = false;
        for c in &task.snapshot.criteria {
            if step.proves_kind(c.rule.kind()) {
                self.record_proof(&task,key,&json!({"ac_key":c.ac_key,"artifact_hash":task.hash,"status":status,"summary":note}))?;
                submitted = true;
            }
        }
        if submitted && task.snapshot.state == TaskState::Submitted {
            self.set_task_state(&task.id, TaskState::Evaluating)?;
            self.event("task.evaluating", key, &json!({"task_key":key}))?;
        }
        Ok(())
    }
}

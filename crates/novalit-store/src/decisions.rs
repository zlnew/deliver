//! A decision or reply and its event share the store's immediate transaction.
use crate::{Audit, Request, Response, Store, StoreError as Error, Write};
use novalit_core::types::{SpecKey, TaskState};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

pub(crate) fn words(text: &str) -> Result<(), Error> {
    if text.trim().is_empty() || text.chars().count() > 2000 {
        return Err(Error::Validation);
    }
    Ok(())
}

impl Store {
    pub fn propose_spec(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        rev: i64,
    ) -> Result<Response, Error> {
        if rev < 1 || spec.parse::<SpecKey>().is_err() {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/propose",
                path: json!({"slug":slug,"spec_key":spec,"rev":rev}),
                body: json!({}),
            },
            |w| {
                let id = w.proposable(spec, rev)?;
                w.record_decision(&id, spec, rev, "PROPOSED", None)
            },
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn decide_spec(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        rev: i64,
        decision: &str,
        comment: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        words(comment)?;
        if rev < 1 || spec.parse::<SpecKey>().is_err() {
            return Err(Error::Validation);
        }
        let state = match decision {
            "REQUEST_REVISION" => "CHANGES",
            "REJECT" => "REJECTED",
            _ => return Err(Error::Validation),
        };
        self.write(Request{audit,slug,method:"POST",
            route:"/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/decide",
            path:json!({"slug":slug,"spec_key":spec,"rev":rev}),body:json!({"decision":decision,"comment":comment,"confirm":confirm})}, |w|{
            let (id,proposed):(String,bool)=w.db.query_row(
                "SELECT v.id,coalesce(p.proposal->>'state'='PROPOSED',0)
                 FROM specs s JOIN spec_revisions v ON v.spec_id=s.id AND v.project_id=s.project_id
                 JOIN revision_proposals p ON p.id=v.id WHERE s.project_id=? AND s.spec_key=? AND v.rev=?",
                params![w.project_id,spec,rev], |r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::NotFound)?;
            if !proposed{return Err(Error::InvalidTransition);}
            w.record_decision(&id,spec,rev,state,Some(comment))
        })
    }

    pub fn ask_task(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        question: &str,
    ) -> Result<Response, Error> {
        words(question)?;
        let req = crate::submit::request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/ask",
            &json!({"question":question}),
            &["question"],
        )?;
        self.write(req, |w| {
            let task = w.proof_task(key)?;
            if !task.snapshot.active() {
                return Err(Error::InvalidTransition);
            }
            if task.snapshot.question_open {
                return Err(Error::OpenQuestion);
            }
            w.db.execute(
                "INSERT INTO task_questions(task_id,words,actor,at) VALUES(?,?,?,?)",
                params![task.id, question, w.audit.actor, w.now],
            )?;
            let data = json!({"task_key":key,"question":question,"comment":question});
            w.event("task.asked", key, &data)?;
            Ok(data)
        })
    }

    pub fn answer_task(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        answer: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        words(answer)?;
        let req = crate::submit::request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/answer",
            &json!({"answer":answer,"confirm":confirm}),
            &["answer", "confirm"],
        )?;
        self.write(req, |w| {
            let task = w.proof_task(key)?;
            if !task.snapshot.active() || !task.snapshot.question_open {
                return Err(Error::InvalidTransition);
            }
            w.db.execute(
                "INSERT INTO task_questions(task_id,answer_to,words,actor,at)
                SELECT task_id,id,?,?,? FROM questions WHERE task_id=? AND answer IS NULL",
                params![answer, w.audit.actor, w.now, task.id],
            )?;
            w.event(
                "task.answered",
                key,
                &json!({"task_key":key,"comment":answer}),
            )?;
            // Existing attention (including drift) still needs its own decision.
            let mut data = if task.snapshot.state == TaskState::Open && !task.snapshot.drift {
                w.decide(key)?
            } else {
                json!({"task_state":task.snapshot.state})
            };
            data["task_key"] = json!(key);
            data["answer"] = json!(answer);
            Ok(data)
        })
    }
}

impl Write<'_> {
    fn record_decision(
        &self,
        id: &str,
        spec: &str,
        rev: i64,
        state: &str,
        comment: Option<&str>,
    ) -> Result<Value, Error> {
        self.db.execute(
            "INSERT INTO spec_decisions(spec_rev_id,state,actor,at,words) VALUES(?,?,?,?,?)",
            params![id, state, self.audit.actor, self.now, comment],
        )?;
        let kind = match state {
            "PROPOSED" => "spec.proposed",
            "CHANGES" => "spec.revision_requested",
            "REJECTED" => "spec.rejected",
            _ => return Err(Error::InvalidData),
        };
        let data = json!({"spec_key":spec,"rev":rev,"state":state,"comment":comment});
        self.event(kind, spec, &data)?;
        Ok(data)
    }
}

//! Task planning and guarded workflow steps (REQ-DLV-007/008).
use crate::{Audit, Request, Response, Store, StoreError as Error, Write, write::IdTable};
use deliver_core::{
    transition::{Action, Decision, RejectReason, TaskSnapshot, transition},
    types::{AcSet, RiskLevel, SpecKey, TaskKey, TaskState},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashSet;

fn request<'a>(
    audit: Audit<'a>,
    slug: &'a str,
    route: &'static str,
    key: Option<&str>,
    body: Value,
) -> Request<'a> {
    let mut path = json!({"slug":slug});
    if let Some(key) = key {
        path["task_key"] = json!(key);
    }
    Request {
        audit,
        slug,
        method: "POST",
        route,
        path,
        body,
    }
}

impl Store {
    /// Dependencies use project-local TASK keys, including forward references
    /// to keys allocated by this batch. Any failure rolls back the counter too.
    pub fn plan_tasks(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        rev: i64,
        tasks: &[Value],
    ) -> Result<Response, Error> {
        if spec.parse::<SpecKey>().is_err() || rev < 1 || tasks.is_empty() {
            return Err(Error::Validation);
        }
        let inputs = tasks
            .iter()
            .map(validate_task)
            .collect::<Result<Vec<_>, _>>()?;
        let r = request(
            audit,
            slug,
            "/api/v1/projects/{slug}/tasks",
            None,
            json!({"spec_key":spec,"rev":rev,"tasks":tasks}),
        );
        self.write(r, |w| {
            let (sid, pin, status): (String, String, String) =
                w.db.query_row(
                    "SELECT s.id,v.id,v.status FROM specs s JOIN spec_revisions v
                 ON v.spec_id=s.id AND v.project_id=s.project_id
                 WHERE s.project_id=? AND s.spec_key=? AND v.rev=?",
                    params![w.project_id, spec, rev],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
                .ok_or(Error::NotFound)?;
            if status != "APPROVED" {
                return Err(Error::SpecNotApproved);
            }
            let mut rows = Vec::with_capacity(tasks.len());
            for item in &inputs {
                let key = w.allocate("TASK")?;
                let id = w.insert_task(&key, &sid, &pin, item)?;
                rows.push((key, id));
            }
            let mut keys = Vec::with_capacity(tasks.len());
            for ((key, id), item) in rows.into_iter().zip(inputs) {
                w.link_dependencies(&id, &item.deps)?;
                w.event(
                    "task.created",
                    &key,
                    &json!({"task_key":key,"spec_key":spec,"rev":rev}),
                )?;
                keys.push(key);
            }
            Ok(json!({"task_keys":keys,"state":"DRAFT"}))
        })
    }

    pub fn ready_task(&self, audit: Audit<'_>, slug: &str, key: &str) -> Result<Response, Error> {
        let r = request(
            audit,
            slug,
            "/api/v1/projects/{slug}/tasks/{task_key}/ready",
            Some(key),
            json!({}),
        );
        self.write(r, |w| {
            let task = w.task(key)?;
            task.check(Action::Ready)?;
            w.set_task_state(&task.id, TaskState::Ready)?;
            w.event("task.ready", key, &json!({"task_key":key}))?;
            Ok(json!({"task_key":key,"state":"READY"}))
        })
    }

    pub fn dispatch_tasks(
        &self,
        audit: Audit<'_>,
        slug: &str,
        keys: &[&str],
    ) -> Result<Response, Error> {
        if keys.is_empty() {
            return Err(Error::Validation);
        }
        let r = request(
            audit,
            slug,
            "/api/v1/projects/{slug}/tasks/dispatch",
            None,
            json!({"task_keys":keys}),
        );
        self.write(r, |w| {
            let mut seen = HashSet::new();
            let mut dispatched = Vec::new();
            let mut blocked = Vec::new();
            for &key in keys {
                if !seen.insert(key) {
                    continue;
                }
                let reason = match w.task(key) {
                    Err(Error::NotFound) => "NOT_FOUND",
                    Err(Error::Validation) => "VALIDATION_ERROR",
                    Err(e) => return Err(e),
                    Ok(task) => match task.check(Action::Dispatch) {
                        Err(Error::DependencyUnmet) => "DEPENDENCY_UNMET",
                        Err(Error::SpecNotApproved) => "SPEC_NOT_APPROVED",
                        Err(_) => "INVALID_TRANSITION",
                        Ok(()) => {
                            w.set_task_state(&task.id, TaskState::Dispatched)?;
                            w.event("task.dispatched", key, &json!({"task_key":key}))?;
                            dispatched.push(key);
                            continue;
                        }
                    },
                };
                blocked.push(json!({"task_key":key,"reason":reason}));
            }
            Ok(json!({"dispatched":dispatched,"blocked":blocked}))
        })
    }

    pub fn claim_task(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        agent_name: Option<&str>,
    ) -> Result<Response, Error> {
        if agent_name.is_some_and(|a| a.trim().is_empty()) {
            return Err(Error::Validation);
        }
        let r = request(
            audit,
            slug,
            "/api/v1/projects/{slug}/tasks/{task_key}/claim",
            Some(key),
            json!({"agent_name":agent_name}),
        );
        self.write(r, |w| {
            let task = w.task(key)?;
            if task.snapshot.state == TaskState::InProgress {
                return Err(Error::Conflict);
            }
            if w.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM flows WHERE project_id=?)",
                [&w.project_id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(Error::InvalidTransition);
            }
            task.check(Action::Claim)?;
            let changed = w.db.execute(
                "UPDATE tasks SET state='IN_PROGRESS',claimed_by=?,updated_at=?
                 WHERE id=? AND project_id=? AND state='DISPATCHED'",
                params![
                    agent_name.unwrap_or(audit.actor),
                    w.now,
                    task.id,
                    w.project_id
                ],
            )?;
            if changed != 1 {
                return Err(Error::Conflict);
            }
            let mut stmt = w.db.prepare(
                "SELECT CASE WHEN r.id IS NOT NULL THEN c.ac_key END
                 FROM task_criteria tc JOIN tasks t ON t.id=tc.task_id
                 LEFT JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
                 LEFT JOIN requirements r ON r.id=c.requirement_id AND r.project_id=t.project_id
                 AND r.spec_rev_id=t.spec_rev_id
                 WHERE t.id=? AND t.project_id=? ORDER BY c.id",
            )?;
            let mut keys = Vec::new();
            let mut rows = stmt.query(params![task.id, w.project_id])?;
            while let Some(row) = rows.next()? {
                keys.push(row.get::<_, Option<String>>(0)?.ok_or(Error::InvalidData)?);
            }
            if keys.is_empty() {
                return Err(Error::InvalidData);
            }
            w.event("task.claimed", key, &json!({"task_key":key}))?;
            Ok(json!({"task_key":key,"state":"IN_PROGRESS","pinned_criteria":keys}))
        })
    }

    pub fn cancel_task(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        reason: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        if reason.trim().is_empty() {
            return Err(Error::Validation);
        }
        let r = request(
            audit,
            slug,
            "/api/v1/projects/{slug}/tasks/{task_key}/cancel",
            Some(key),
            json!({"reason":reason,"confirm":confirm}),
        );
        self.write(r, |w| {
            let task = w.task(key)?;
            task.check(Action::Cancel { confirmed: confirm })?;
            w.stop_step(&task.id)?;
            w.set_task_state(&task.id, TaskState::Canceled)?;
            w.canceled_event(key,Some(reason))?;
            let attention = w.resolve_open(
                &task.id,
                None,
                deliver_core::types::AttentionDecision::Cancel,
                Some(reason),
            )?;
            if let Some(atn) = attention {
                w.event(
                    "attention.resolved",
                    &atn,
                    &json!({"task_key":key,"attention_key":atn,"decision":"CANCEL","override":false}),
                )?;
            }
            Ok(json!({"task_key":key,"state":"CANCELED"}))
        })
    }
}

struct Task {
    id: String,
    snapshot: TaskSnapshot,
}

impl Task {
    fn check(&self, action: Action) -> Result<(), Error> {
        match transition(&self.snapshot, action) {
            Decision::Accepted { .. } => Ok(()),
            Decision::Rejected { reasons } => Err(match reasons.first() {
                Some(RejectReason::DependenciesUnmet) => Error::DependencyUnmet,
                Some(RejectReason::SpecDriftBlocks) => Error::SpecNotApproved,
                _ => Error::InvalidTransition,
            }),
        }
    }
}

struct TaskInput<'a> {
    title: &'a str,
    risk: RiskLevel,
    acs: AcSet,
    description: &'a str,
    target: Option<&'a str>,
    deps: Vec<TaskKey>,
}

fn validate_task(item: &Value) -> Result<TaskInput<'_>, Error> {
    let fields = item.as_object().ok_or(Error::Validation)?;
    for name in fields.keys() {
        if !matches!(
            name.as_str(),
            "title" | "risk" | "ac_keys" | "description" | "target_uri" | "depends_on"
        ) {
            return Err(Error::Validation);
        }
    }
    let title = item["title"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(Error::Validation)?;
    let risk: RiskLevel =
        serde_json::from_value(item["risk"].clone()).map_err(|_| Error::Validation)?;
    let acs: AcSet =
        serde_json::from_value(item["ac_keys"].clone()).map_err(|_| Error::Validation)?;
    let optional = |field: &str| {
        item.get(field)
            .map(|v| v.as_str().ok_or(Error::Validation))
            .transpose()
    };
    let description = optional("description")?.unwrap_or_default();
    let target = optional("target_uri")?;
    let deps = item
        .get("depends_on")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|_| Error::Validation)?
        .unwrap_or_default();
    Ok(TaskInput {
        title,
        risk,
        acs,
        description,
        target,
        deps,
    })
}

impl Write<'_> {
    fn insert_task(
        &self,
        key: &str,
        sid: &str,
        pin: &str,
        item: &TaskInput<'_>,
    ) -> Result<String, Error> {
        let id = self.next_id(IdTable::Tasks)?;
        self.db.execute(
            "INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,
            description,risk,state,target_uri,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,'DRAFT',?,?,?)",
            params![
                id,
                self.project_id,
                key,
                sid,
                pin,
                item.title,
                item.description,
                item.risk.to_string(),
                item.target,
                self.now,
                self.now
            ],
        )?;
        let mut link = self.db.prepare_cached(
            "INSERT INTO task_criteria(task_id,criterion_id)
             SELECT ?,c.id FROM criteria c JOIN requirements r
             ON r.id=c.requirement_id AND r.project_id=c.project_id
             WHERE c.project_id=? AND c.ac_key=? AND r.spec_rev_id=?",
        )?;
        for ac in item.acs.keys() {
            if link.execute(params![id, self.project_id, ac.to_string(), pin])? != 1 {
                return Err(Error::Validation);
            }
        }
        Ok(id)
    }

    fn link_dependencies(&self, id: &str, deps: &[TaskKey]) -> Result<(), Error> {
        let mut seen = HashSet::new();
        for dep in deps {
            let key = dep.to_string();
            if !seen.insert(key.clone()) {
                return Err(Error::Validation);
            }
            // An edge closes a cycle iff its destination already reaches its
            // source. UNION visits each reachable vertex once, including self.
            let changed = self.db.execute(
                "WITH RECURSIVE reachable(id) AS (
                    SELECT id FROM tasks WHERE project_id=?1 AND task_key=?2
                    UNION
                    SELECT d.depends_on_id FROM task_dependencies d
                    JOIN reachable r ON d.task_id=r.id
                    JOIN tasks p ON p.id=d.depends_on_id AND p.project_id=?1
                 )
                 INSERT INTO task_dependencies(task_id,depends_on_id)
                 SELECT ?3,id FROM tasks WHERE project_id=?1 AND task_key=?2
                 AND NOT EXISTS (SELECT 1 FROM reachable WHERE id=?3)",
                params![self.project_id, key, id],
            )?;
            if changed != 1 {
                return Err(Error::Validation);
            }
        }
        Ok(())
    }

    pub(crate) fn canceled_event(&self, key: &str, reason: Option<&str>) -> Result<(), Error> {
        let mut payload = json!({"task_key":key});
        if let Some(reason) = reason {
            payload["reason"] = json!(reason);
        }
        self.event("task.canceled", key, &payload)?;
        Ok(())
    }

    pub(crate) fn set_task_state(&self, id: &str, to: TaskState) -> Result<(), Error> {
        if self.db.execute(
            "UPDATE tasks SET state=?,updated_at=? WHERE project_id=? AND id=?",
            params![to.to_string(), self.now, self.project_id, id],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    pub(crate) fn can_claim(&self, key: &str) -> Result<bool, Error> {
        Ok(self.task(key)?.check(Action::Claim).is_ok())
    }

    fn task(&self, key: &str) -> Result<Task, Error> {
        key.parse::<TaskKey>().map_err(|_| Error::Validation)?;
        // Approval compares every actual pin; an unaffected SUPERSEDED pin
        // remains valid (schema §6.6). Never infer drift from age alone.
        let mut stmt = self.db.prepare_cached(
            "SELECT t.id,t.state,t.risk,t.ambiguity_flag,t.claimed_by IS NOT NULL,
             t.artifact_hash IS NOT NULL,t.spec_drift_flag OR v.status='DRAFT',
             NOT EXISTS(SELECT 1 FROM task_dependencies d
                LEFT JOIN tasks p ON p.id=d.depends_on_id AND p.project_id=t.project_id
                WHERE d.task_id=t.id AND p.state IS NOT 'DELIVERED')
             FROM tasks t JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id
             JOIN spec_revisions v ON v.id=t.spec_rev_id AND v.project_id=t.project_id
             AND v.spec_id=s.id
             WHERE t.project_id=? AND t.task_key=?",
        )?;
        let mut rows = stmt.query(params![self.project_id, key])?;
        let row = rows.next()?.ok_or(Error::NotFound)?;
        Ok(Task {
            id: row.get(0)?,
            snapshot: TaskSnapshot {
                flow_flags: None,
                state: row
                    .get::<_, String>(1)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                risk: row
                    .get::<_, String>(2)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                ambiguity_flag: row.get(3)?,
                claimed: row.get(4)?,
                artifact_bound: row.get(5)?,
                drift_flag: row.get(6)?,
                dependencies_delivered: row.get(7)?,
                // None of these four actions evaluates evidence.
                criteria: vec![],
                proofs: vec![],
            },
        })
    }
}

use crate::{Audit, Request, Response, Store, StoreError as Error, Write, write::IdTable};
use novalit_core::types::{AcSet, SpecKey, TaskKey, TaskState};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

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
            let mut keys = Vec::new();
            for item in &inputs {
                let key = w.allocate("TASK")?;
                w.insert_task(&key, &sid, &pin, item)?;
                w.event(
                    "task.created",
                    &key,
                    &json!({"task_key":key,"spec_key":spec,"rev":rev}),
                )?;
                keys.push(key);
            }
            Ok(json!({"task_keys":keys,"state":"OPEN"}))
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
            key.parse::<TaskKey>().map_err(|_| Error::Validation)?;
            let task = w.proof_task(key)?;
            if !task.snapshot.active() {
                return Err(Error::InvalidTransition);
            }
            let pending=w.pending_spec(&task.id)?;
            w.set_task_state(&task.id, TaskState::Canceled)?;
            w.canceled_event(key,Some(reason))?;
            let attention = w.resolve_open(
                &task.id,
                None,
                novalit_core::types::AttentionDecision::Cancel,
                Some(reason),
            )?;
            if let Some(atn) = attention {
                w.event(
                    "attention.resolved",
                    &atn,
                    &json!({"task_key":key,"attention_key":atn,"decision":"CANCEL","override":false,"comment":reason}),
                )?;
            }
            if let Some(sid)=pending {w.check_proven(&sid)?;}
            Ok(json!({"task_key":key,"state":"CANCELED"}))
        })
    }
}

struct TaskInput<'a> {
    title: &'a str,
    acs: AcSet,
    description: &'a str,
    target: Option<&'a str>,
}

fn validate_task(item: &Value) -> Result<TaskInput<'_>, Error> {
    let fields = item.as_object().ok_or(Error::Validation)?;
    for name in fields.keys() {
        if !matches!(
            name.as_str(),
            "title" | "ac_keys" | "description" | "target_uri"
        ) {
            return Err(Error::Validation);
        }
    }
    let title = item["title"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(Error::Validation)?;
    let acs: AcSet =
        serde_json::from_value(item["ac_keys"].clone()).map_err(|_| Error::Validation)?;
    let optional = |field: &str| {
        item.get(field)
            .map(|v| v.as_str().ok_or(Error::Validation))
            .transpose()
    };
    let description = optional("description")?.unwrap_or_default();
    let target = optional("target_uri")?;
    Ok(TaskInput {
        title,
        acs,
        description,
        target,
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
                "low",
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

    pub(crate) fn canceled_event(&self, key: &str, reason: Option<&str>) -> Result<(), Error> {
        let mut payload = json!({"task_key":key});
        if let Some(reason) = reason {
            payload["reason"] = json!(reason);
            payload["comment"] = json!(reason);
        }
        self.event("task.canceled", key, &payload)?;
        Ok(())
    }

    pub(crate) fn set_task_state(&self, id: &str, to: TaskState) -> Result<(), Error> {
        if self.db.execute(
            "UPDATE tasks SET state=?,updated_at=? WHERE project_id=? AND id=?",
            params![
                if to == TaskState::Open {
                    "IN_PROGRESS".to_string()
                } else {
                    to.to_string()
                },
                self.now,
                self.project_id,
                id
            ],
        )? != 1
        {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}

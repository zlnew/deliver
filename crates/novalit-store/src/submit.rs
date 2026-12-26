use crate::{Audit, Request, Response, Store, StoreError as Error, Write};
use novalit_core::{canonical::Sha256Hex, types::TaskKey};
use rusqlite::{OptionalExtension, params};

pub(crate) fn stored_copy(db: &rusqlite::Connection, task: &str) -> Result<Option<Vec<u8>>, Error> {
    Ok(db
        .query_row(
            "SELECT CAST(content AS BLOB) FROM artifact_copies WHERE task_id=?",
            [task],
            |row| row.get(0),
        )
        .optional()?)
}

pub(crate) fn check_copy(field: &'static str, expected: &str, bytes: &[u8]) -> Result<(), Error> {
    let received = novalit_core::canonical::sha256_hex(bytes).to_string();
    if received != expected {
        return Err(Error::CopyMismatch {
            field,
            expected: expected.to_owned(),
            received,
        });
    }
    Ok(())
}
use serde_json::{Value, json};

pub(crate) fn request<'a>(
    audit: Audit<'a>,
    slug: &'a str,
    key: &str,
    route: &'static str,
    body: &Value,
    fields: &[&str],
) -> Result<Request<'a>, Error> {
    key.parse::<TaskKey>().map_err(|_| Error::Validation)?;
    if body
        .as_object()
        .ok_or(Error::Validation)?
        .keys()
        .any(|k| !fields.contains(&k.as_str()))
    {
        return Err(Error::Validation);
    }
    Ok(Request {
        audit,
        slug,
        method: "POST",
        route,
        path: json!({"slug":slug,"task_key":key}),
        body: body.clone(),
    })
}
pub(crate) fn string<'a>(
    body: &'a Value,
    name: &str,
    max: usize,
) -> Result<Option<&'a str>, Error> {
    body.get(name)
        .map(|v| {
            v.as_str()
                .filter(|s| s.chars().count() <= max)
                .ok_or(Error::Validation)
        })
        .transpose()
}
pub(crate) fn hash(body: &Value) -> Result<&str, Error> {
    let value = body["artifact_hash"].as_str().ok_or(Error::Validation)?;
    value.parse::<Sha256Hex>().map_err(|_| Error::Validation)?;
    Ok(value)
}

pub(crate) struct ProofTask {
    pub id: String,
    pub keys: Vec<String>,
    pub hash: Option<String>,
    pub snapshot: novalit_core::policy::Work,
}
impl Write<'_> {
    pub(crate) fn proof_task(&self, key: &str) -> Result<ProofTask, Error> {
        let mut stmt = self.db.prepare_cached(
 "SELECT t.id,t.artifact_hash,t.public_state,t.needs_new_work,t.spec_drift_flag OR v.status='DRAFT',
             EXISTS(SELECT 1 FROM questions WHERE task_id=t.id AND answer IS NULL) FROM current_tasks t JOIN spec_revisions v ON
             v.id=t.spec_rev_id AND v.project_id=t.project_id
             JOIN specs s ON s.id=v.spec_id AND s.id=t.spec_id AND s.project_id=t.project_id
             WHERE t.project_id=? AND t.task_key=?",
        )?;
        let mut rows = stmt.query(params![self.project_id, key])?;
        let row = rows.next()?.ok_or(Error::NotFound)?;
        let hash: Option<String> = row.get(1)?;
        Ok(ProofTask {
            id: row.get(0)?,
            keys: vec![],
            snapshot: novalit_core::policy::Work {
                state: row
                    .get::<_, String>(2)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                bound: hash.is_some(),
                needs_new_work: row.get(3)?,
                drift: row.get(4)?,
                question_open: row.get(5)?,
                checks: vec![],
            },
            hash,
        })
    }

    pub(crate) fn void_receipts(
        &self,
        task: &ProofTask,
        key: &str,
        criterion: Option<&str>,
        reason: &str,
    ) -> Result<usize, Error> {
        // Void before task_rebind so the injected transaction clock is used.
        let mut stmt = self.db.prepare(
            "UPDATE attestations SET voided_at=?,void_reason=?
             WHERE task_id=? AND voided_at IS NULL AND (?4 IS NULL OR criterion_id=?4) RETURNING
             project_id,att_key",
        )?;
        let mut keys = Vec::new();
        let mut rows = stmt.query(params![self.now, reason, task.id, criterion])?;
        while let Some(r) = rows.next()? {
            if r.get::<_, String>(0)? != self.project_id {
                return Err(Error::InvalidData);
            }
            keys.push(r.get::<_, String>(1)?);
        }
        keys.sort_by(|a, b| (a.len(), a).cmp(&(b.len(), b)));
        for att in &keys {
            self.event(
                "attestation.voided",
                att,
                &json!({"task_key":key,"void_reason":reason}),
            )?;
        }
        Ok(keys.len())
    }
}
impl Store {
    pub fn submit_artifact(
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
            "/api/v1/projects/{slug}/tasks/{task_key}/artifact",
            body,
            &["artifact_uri", "artifact_hash", "summary", "artifact_text"],
        )?;
        let artifact = Artifact::parse(body)?;
        self.write(req, |w| {
            let task = w.proof_task(key)?;
            w.submit(&task, key, artifact)
        })
    }
}

pub(crate) struct Artifact<'a> {
    uri: &'a str,
    hash: &'a str,
    text: Option<&'a str>,
    summary: Option<&'a str>,
}

impl<'a> Artifact<'a> {
    pub(crate) fn parse(body: &'a Value) -> Result<Self, Error> {
        let uri = string(body, "artifact_uri", 1024)?
            .filter(|u| !u.trim().is_empty())
            .ok_or(Error::Validation)?;
        let hash = hash(body)?;
        let summary = string(body, "summary", 2000)?;
        let text = body
            .get("artifact_text")
            .map(|v| v.as_str().ok_or(Error::Validation))
            .transpose()?;
        if let Some(text) = text {
            if text.len() > 262144 || text.contains('\0') {
                return Err(Error::InvalidCopy);
            }
            check_copy("artifact_text", hash, text.as_bytes())?;
        }
        Ok(Self {
            uri,
            hash,
            text,
            summary,
        })
    }
}

impl Write<'_> {
    pub(crate) fn submit(
        &self,
        task: &ProofTask,
        key: &str,
        artifact: Artifact<'_>,
    ) -> Result<Value, Error> {
        let Artifact {
            uri,
            hash,
            text,
            summary,
        } = artifact;
        let hash_changed = task.hash.as_deref().is_some_and(|old| old != hash);
        if !task.snapshot.can_submit() {
            return Err(Error::InvalidTransition);
        }
        let prior = if text.is_some() && task.hash.as_deref() == Some(hash) {
            stored_copy(self.db, &task.id)?
        } else {
            None
        };
        let repair = prior
            .as_ref()
            .is_some_and(|bytes| check_copy("stored_copy", hash, bytes).is_err());
        let count = self.void_receipts(
            task,
            key,
            None,
            if hash_changed || repair {
                "ARTIFACT_HASH_CHANGED"
            } else {
                "SUPERSEDED"
            },
        )?;
        if repair {
            // Unbind first: the migration trigger removes only an unbound copy.
            self.db
                .execute("UPDATE tasks SET artifact_hash=NULL WHERE id=?", [&task.id])?;
        }
        if hash_changed {
            let change = json!({
                "task_key": key,
                "previous_hash": task.hash,
                "artifact_hash": hash
            });
            self.event("task.artifact_changed", key, &change)?;
        }
        self.db.execute(
            "UPDATE tasks SET state=?,artifact_uri=?,artifact_hash=?,updated_at=?
                 WHERE id=? AND project_id=?",
            params!["SUBMITTED", uri, hash, self.now, task.id, self.project_id],
        )?;
        if let Some(content) = text.filter(|_| prior.is_none() || repair) {
            self.db.execute("INSERT INTO artifact_copies(task_id,project_id,artifact_hash,content,created_at) VALUES(?,?,?,?,?)",params![task.id,self.project_id,hash,content,self.now])?;
        }
        let submitted = json!({
            "task_key":key,
            "artifact_hash":hash,
            "artifact_uri":uri,
            "summary":summary,
        });
        self.event("task.artifact_submitted", key, &submitted)?;
        let mut data = self.decide(key)?;
        data["task_key"] = json!(key);
        data["state"] = data["task_state"].take();
        data.as_object_mut().unwrap().remove("task_state");
        data["voided_attestations"] = json!(count);
        Ok(data)
    }
}

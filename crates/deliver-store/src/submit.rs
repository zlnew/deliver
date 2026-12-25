//! Artifact and ambiguity transitions. No artifact or evidence URI is dereferenced.
use crate::{Audit, Request, Response, Store, StoreError as Error, Write};
use deliver_core::{
    canonical::Sha256Hex,
    transition::{Action, Decision, RejectReason, TaskSnapshot, transition},
    types::{TaskKey, TaskState},
};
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
    let received = deliver_core::canonical::sha256_hex(bytes).to_string();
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
    pub hash: Option<String>,
    pub flow: bool,
    pub snapshot: TaskSnapshot,
}
impl ProofTask {
    pub fn guard(&self, action: Action) -> Result<TaskState, Error> {
        match transition(&self.snapshot, action) {
            Decision::Accepted { to, .. } => Ok(to),
            Decision::Rejected { reasons } => Err(match reasons.first() {
                Some(RejectReason::TerminalState(_) | RejectReason::InvalidTransition { .. }) => {
                    Error::InvalidTransition
                }
                Some(RejectReason::ReceiptUnbound) => Error::ArtifactHashMismatch,
                _ => Error::Validation,
            }),
        }
    }
}
impl Write<'_> {
    pub(crate) fn proof_task(&self, key: &str) -> Result<ProofTask, Error> {
        let mut stmt = self.db.prepare_cached(
            "SELECT t.id,t.artifact_hash,t.state,t.risk,t.ambiguity_flag,t.claimed_by IS NOT
             NULL,
             t.spec_drift_flag OR v.status='DRAFT',t.flow_id IS NOT NULL FROM tasks t JOIN spec_revisions v ON
             v.id=t.spec_rev_id AND v.project_id=t.project_id
             JOIN specs s ON s.id=v.spec_id AND s.id=t.spec_id AND s.project_id=t.project_id
             WHERE t.project_id=? AND t.task_key=?",
        )?;
        let mut rows = stmt.query(params![self.project_id, key])?;
        let row = rows.next()?.ok_or(Error::NotFound)?;
        let hash: Option<String> = row.get(1)?;
        Ok(ProofTask {
            id: row.get(0)?,
            flow: row.get(7)?,
            snapshot: TaskSnapshot {
                flow_flags: None,
                state: row
                    .get::<_, String>(2)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                risk: row
                    .get::<_, String>(3)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                ambiguity_flag: row.get(4)?,
                claimed: row.get(5)?,
                drift_flag: row.get(6)?,
                artifact_bound: hash.is_some(),
                // These actions never consult the DAG. Only receipt/evaluate load proof.
                dependencies_delivered: false,
                criteria: vec![],
                proofs: vec![],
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

    pub(crate) fn ambiguity(
        &self,
        task: &ProofTask,
        key: &str,
        note: &str,
    ) -> Result<String, Error> {
        self.db.execute(
            "UPDATE tasks SET state='NEEDS_ATTENTION',ambiguity_flag=1,ambiguity_note=?,
             updated_at=? WHERE id=? AND project_id=?",
            params![note, self.now, task.id, self.project_id],
        )?;
        self.open_attention(
            &task.id,
            key,
            vec![json!({"code":"AMBIGUITY_FLAGGED","detail":note})],
        )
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
            &[
                "artifact_uri",
                "artifact_hash",
                "ambiguity",
                "summary",
                "artifact_text",
            ],
        )?;
        let artifact = Artifact::parse(body)?;
        self.write(req, |w| {
            let task = w.proof_task(key)?;
            if task.flow {
                return Err(Error::InvalidTransition);
            }
            w.submit(&task, key, artifact)
        })
    }

    pub fn flag_ambiguity(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        reason: &str,
    ) -> Result<Response, Error> {
        if reason.trim().is_empty() || reason.chars().count() > 2000 {
            return Err(Error::Validation);
        }
        let req = request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/ambiguity",
            &json!({"reason":reason}),
            &["reason"],
        )?;
        self.write(req, |w| {
            let task = w.proof_task(key)?;
            let state = task.guard(Action::FlagAmbiguity)?;
            w.stop_step(&task.id)?;
            let atn = w.ambiguity(&task, key, reason)?;
            Ok(json!({"task_key":key,"state":state,"attention_key":atn}))
        })
    }
}

pub(crate) struct Artifact<'a> {
    uri: &'a str,
    hash: &'a str,
    text: Option<&'a str>,
    summary: Option<&'a str>,
    ambiguity: bool,
}

impl<'a> Artifact<'a> {
    pub(crate) fn parse(body: &'a Value) -> Result<Self, Error> {
        let uri = string(body, "artifact_uri", 1024)?
            .filter(|u| !u.trim().is_empty())
            .ok_or(Error::Validation)?;
        let hash = hash(body)?;
        let summary = string(body, "summary", 2000)?;
        let ambiguity = body
            .get("ambiguity")
            .map(|v| v.as_bool().ok_or(Error::Validation))
            .transpose()?
            .unwrap_or(false);
        if ambiguity && summary.is_none_or(|s| s.trim().is_empty()) {
            return Err(Error::Validation);
        }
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
            ambiguity,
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
            ambiguity,
        } = artifact;
        let hash_changed = task.hash.as_deref().is_some_and(|old| old != hash);
        let state = task.guard(Action::SubmitArtifact {
            hash_changed,
            ambiguity,
            summary_nonblank: summary.is_some_and(|s| !s.trim().is_empty()),
        })?;
        let prior = if text.is_some() && task.hash.as_deref() == Some(hash) {
            stored_copy(self.db, &task.id)?
        } else {
            None
        };
        let repair = prior
            .as_ref()
            .is_some_and(|bytes| check_copy("stored_copy", hash, bytes).is_err());
        let mut count = 0;
        if hash_changed || repair || task.flow {
            count = self.void_receipts(
                task,
                key,
                None,
                if task.flow && !hash_changed && !repair {
                    "SUPERSEDED"
                } else {
                    "ARTIFACT_HASH_CHANGED"
                },
            )?;
        }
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
            "UPDATE tasks SET state=?,artifact_uri=?,artifact_hash=?,flags_json=NULL,updated_at=?
                 WHERE id=? AND project_id=?",
            params![
                state.to_string(),
                uri,
                hash,
                self.now,
                task.id,
                self.project_id
            ],
        )?;
        if let Some(content) = text.filter(|_| prior.is_none() || repair) {
            self.db.execute("INSERT INTO artifact_copies(task_id,project_id,artifact_hash,content,created_at) VALUES(?,?,?,?,?)",params![task.id,self.project_id,hash,content,self.now])?;
        }
        let submitted = json!({
            "task_key":key,
            "artifact_hash":hash,
            "artifact_uri":uri,
            "summary":summary,
            "ambiguity":ambiguity
        });
        self.event("task.artifact_submitted", key, &submitted)?;
        let mut data = json!({"task_key":key,"state":state,"voided_attestations":count});
        if ambiguity {
            let note = summary.ok_or(Error::Validation)?;
            data["attention_key"] = json!(self.ambiguity(task, key, note)?);
        }
        Ok(data)
    }
}

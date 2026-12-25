//! One OPEN item per task. Keep the caller's event ordering on resolution.
use crate::{
    Audit, Request, Response, Store, StoreError as Error, Write, attest::reason_items,
    revisions::rejection, write::IdTable,
};
use deliver_core::{
    transition::{Action, Decision, Effect, ResolveInput, transition},
    types::{AtnKey, AttentionDecision, AttentionReason, TaskState},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

impl Write<'_> {
    pub(crate) fn open_attention(
        &self,
        task: &str,
        key: &str,
        mut reasons: Vec<Value>,
    ) -> Result<String, Error> {
        let open: Option<(String, String, String)> = self
            .db
            .query_row(
                "SELECT project_id,atn_key,reasons_json FROM attention_items WHERE task_id=? AND
             status='OPEN'",
                [task],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (kind, atn) = if let Some((project, atn, raw)) = open {
            if project != self.project_id {
                return Err(Error::InvalidData);
            }
            merge_reasons(&mut reasons, stored_reasons(&raw)?, false);
            self.db.execute(
                "UPDATE attention_items SET reasons_json=? WHERE project_id=? AND atn_key=? AND
             status='OPEN'",
                params![json!(reasons).to_string(), self.project_id, atn],
            )?;
            ("attention.updated", atn)
        } else {
            let atn = self.allocate("ATN")?;
            self.db.execute(
                "INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,
             created_at) VALUES(?,?,?,?,?,'OPEN',?)",
                params![
                    self.next_id(IdTable::AttentionItems)?,
                    self.project_id,
                    atn,
                    task,
                    json!(reasons).to_string(),
                    self.now
                ],
            )?;
            ("attention.opened", atn)
        };
        self.event(
            kind,
            &atn,
            &json!({"task_key":key,"attention_key":atn,"reasons":reasons}),
        )?;

        Ok(atn)
    }
    pub(crate) fn resolve_open(
        &self,
        task: &str,
        attention: Option<&str>,
        decision: AttentionDecision,
        comment: Option<&str>,
    ) -> Result<Option<String>, Error> {
        Ok(self
            .db
            .query_row(
                "UPDATE attention_items SET status='RESOLVED',decision=?,comment=?,resolved_by=?,
             resolved_src=?,resolved_at=?
             WHERE project_id=? AND task_id=? AND status='OPEN' AND (?8 IS NULL OR atn_key=?8)
             RETURNING atn_key",
                params![
                    decision.to_string(),
                    comment,
                    self.audit.actor,
                    self.audit.source.to_string(),
                    self.now,
                    self.project_id,
                    task,
                    attention
                ],
                |r| r.get(0),
            )
            .optional()?)
    }
}

#[derive(Clone, Copy)]
pub struct ResolveRequest<'a> {
    pub decision: AttentionDecision,
    pub confirm: bool,
    pub override_flag: Option<bool>,
    pub comment: Option<&'a str>,
    pub to_rev: Option<i64>,
    pub ac_keys: Option<&'a [&'a str]>,
}

fn stored_reasons(raw: &str) -> Result<Vec<Value>, Error> {
    let reasons: Vec<Value> = serde_json::from_str(raw).map_err(|_| Error::InvalidData)?;
    for reason in &reasons {
        reason["code"]
            .as_str()
            .ok_or(Error::InvalidData)?
            .parse::<AttentionReason>()
            .map_err(|_| Error::InvalidData)?;
    }
    Ok(reasons)
}

// Keep gate order from the oracle. Include earlier stops without duplicating a gate.
fn merge_reasons(current: &mut Vec<Value>, previous: Vec<Value>, preserve_detail: bool) {
    for reason in previous {
        match current.iter_mut().find(|new| {
            new["code"] == reason["code"]
                && new["ac_key"] == reason["ac_key"]
                && new["flag"] == reason["flag"]
        }) {
            // On sealing, retain the original ambiguity note instead of generic gate text.
            Some(item) if preserve_detail => *item = reason,
            Some(_) => {}
            None => current.push(reason),
        }
    }
}

impl ResolveRequest<'_> {
    pub(crate) fn action(&self, latest: Option<i64>, valid: bool) -> Action {
        Action::ResolveAttention(ResolveInput {
            decision: self.decision,
            override_flag: self.override_flag,
            comment_nonblank: self.comment.is_some_and(|s| !s.trim().is_empty()),
            confirmed: self.confirm,
            repin_fields_present: self.to_rev.is_some() || self.ac_keys.is_some(),
            repin_to_latest_approved: latest.is_some() && self.to_rev == latest,
            repin_ac_keys_valid: valid,
        })
    }

    pub(crate) fn request<'a>(
        &self,
        audit: Audit<'a>,
        slug: &'a str,
        attention: &str,
    ) -> Result<Request<'a>, Error> {
        if !self.confirm {
            return Err(Error::ConfirmRequired);
        }
        if self.comment.is_some_and(|c| c.chars().count() > 2000) {
            return Err(Error::Validation);
        }
        attention.parse::<AtnKey>().map_err(|_| Error::Validation)?;
        Ok(Request {
            audit,
            slug,
            method: "POST",
            route: "/api/v1/projects/{slug}/attention/{attention_key}/resolve",
            path: json!({"slug":slug,"attention_key":attention}),
            body: json!({"decision":self.decision,"confirm":self.confirm,"to_rev":self.to_rev,
                    "ac_keys":self.ac_keys,"comment":self.comment,"override":self.override_flag}),
        })
    }
}

impl Store {
    /// Resolve once under the same writer lock as the proof read and grant insert.
    pub fn resolve_attention(
        &self,
        audit: Audit<'_>,
        slug: &str,
        attention: &str,
        req: ResolveRequest<'_>,
    ) -> Result<Response, Error> {
        if !req.confirm {
            return Err(Error::ConfirmRequired);
        }
        if req.override_flag.is_some() && req.decision != AttentionDecision::Approve {
            return Err(Error::Validation);
        }
        if req.decision == AttentionDecision::RepinSpec {
            return self.resolve_drift(
                audit,
                slug,
                attention,
                req.decision,
                req.confirm,
                req.to_rev,
                req.ac_keys,
                req.comment,
                req.override_flag,
            );
        }
        self.write(req.request(audit, slug, attention)?, |w| {
            w.resolve_item(attention, req)
        })
    }
}

impl Write<'_> {
    fn resolve_item(&self, attention: &str, req: ResolveRequest<'_>) -> Result<Value, Error> {
        let (key, status, raw): (String, String, String) = self
            .db
            .query_row(
                "SELECT t.task_key,a.status,a.reasons_json FROM attention_items a JOIN tasks t
             ON t.id=a.task_id AND t.project_id=a.project_id WHERE a.project_id=? AND a.atn_key=?",
                params![self.project_id, attention],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        if status != "OPEN" {
            return Err(Error::Conflict);
        }
        let stored = stored_reasons(&raw)?;
        let mut task = if req.decision == AttentionDecision::Approve {
            self.evidence(&key)?
        } else {
            self.proof_task(&key)?
        };
        task.snapshot.drift_flag |= stored.iter().any(|r| r["code"] == "SPEC_DRIFT");
        let (to, effects) = match transition(&task.snapshot, req.action(None, false)) {
            Decision::Accepted { to, effects } => (to, effects),
            Decision::Rejected { reasons } => return Err(rejection(reasons.first())),
        };
        self.resolve_open(&task.id, Some(attention), req.decision, req.comment)?
            .ok_or(Error::Conflict)?;
        self.set_task_state(&task.id, to)?;
        match to {
            TaskState::InProgress => {
                self.reset_steps(&task.id)?;
                self.db.execute(
                    "UPDATE tasks SET ambiguity_flag=0,ambiguity_note=NULL
                     WHERE id=? AND project_id=?",
                    params![task.id, self.project_id],
                )?;
            }
            TaskState::Rejected => {
                self.event("task.rejected", &key, &json!({"task_key":key}))?;
            }
            TaskState::Canceled => self.canceled_event(&key, req.comment)?,
            TaskState::Delivered => {}
            _ => return Err(Error::InvalidTransition),
        }
        self.event(
            "attention.resolved",
            attention,
            &json!({"task_key":key,"attention_key":attention,
                "decision":req.decision,"override":req.override_flag==Some(true)}),
        )?;
        let mut data = json!({"attention_key":attention,"task_key":key,"task_state":to});
        let mut sealed = None;
        for effect in effects {
            match effect {
                Effect::SealOverrideReasons { reasons } => {
                    let mut items = reason_items(reasons);
                    merge_reasons(&mut items, stored.clone(), true);
                    sealed = Some(Value::Array(items));
                }
                Effect::IssueGrant { mode } => {
                    data["grant_key"] =
                        json!(self.issue_human(&task.id, &key, mode, sealed.take())?);
                    data["grant_mode"] = json!(mode);
                }
                Effect::ClearAmbiguity | Effect::ResolveOpenAttention { .. } => {}
                _ => return Err(Error::InvalidData),
            }
        }
        Ok(data)
    }
}

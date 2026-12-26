//! One OPEN item per task. Keep the caller's event ordering on resolution.
use crate::{Audit, Request, Response, Store, StoreError as Error, Write, write::IdTable};
use novalit_core::types::{
    AtnKey, AttentionDecision, AttentionReason, CriterionKind, GrantMode, TaskState,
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
            merge_reasons(&mut reasons, stored_reasons(&raw)?);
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
    pub comment: Option<&'a str>,
    pub to_rev: Option<i64>,
    pub ac_keys: Option<&'a [&'a str]>,
}

fn stored_reasons(raw: &str) -> Result<Vec<Value>, Error> {
    let reasons: Vec<Value> = serde_json::from_str(raw).map_err(|_| Error::InvalidData)?;
    for reason in &reasons {
        let code = reason["code"].as_str().ok_or(Error::InvalidData)?;
        // Older items and sealed exceptions can carry historical reason codes.
        if !matches!(
            code,
            "LOW_RISK_REQUIRED"
                | "FLAG_NOT_ALLOWED"
                | "GATE_FAILED"
                | "EVAL_BORDERLINE"
                | "MISSING_EVIDENCE"
                | "STALE_EVIDENCE"
                | "AMBIGUITY_FLAGGED"
                | "TRIES_USED"
        ) {
            code.parse::<AttentionReason>()
                .map_err(|_| Error::InvalidData)?;
        }
    }
    Ok(reasons)
}

// Keep legacy reasons visible on an existing open item.
fn merge_reasons(current: &mut Vec<Value>, previous: Vec<Value>) {
    for reason in previous {
        // A changed plan must be pinned again before approval can be offered.
        if reason["code"] == "HUMAN_CRITERION" && current.iter().any(|r| r["code"] == "SPEC_DRIFT")
        {
            continue;
        }
        match current.iter_mut().find(|new| {
            new["code"] == reason["code"]
                && new["ac_key"] == reason["ac_key"]
                && new["flag"] == reason["flag"]
        }) {
            Some(_) => {}
            None => current.push(reason),
        }
    }
}

impl ResolveRequest<'_> {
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
                    "ac_keys":self.ac_keys,"comment":self.comment}),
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
        task.snapshot.drift |= stored.iter().any(|r| r["code"] == "SPEC_DRIFT");

        if req.to_rev.is_some()
            || req.ac_keys.is_some()
            || (req.decision == AttentionDecision::RequestRevision
                && req.comment.is_none_or(|c| c.trim().is_empty()))
        {
            return Err(Error::Validation);
        }
        if req.decision == AttentionDecision::Approve && task.snapshot.question_open {
            return Err(Error::OpenQuestion);
        }
        let to = task
            .snapshot
            .resolve(req.decision)
            .ok_or(Error::InvalidTransition)?;
        let pending = if to == TaskState::Open {
            None
        } else {
            self.pending_spec(&task.id)?
        };
        self.resolve_open(&task.id, Some(attention), req.decision, req.comment)?
            .ok_or(Error::Conflict)?;
        self.set_task_state(&task.id, to)?;
        match to {
            TaskState::Rejected => {
                let mut payload = json!({"task_key":key});
                if let Some(comment) = req.comment {
                    payload["comment"] = json!(comment);
                }
                self.event("task.rejected", &key, &payload)?;
            }
            TaskState::Canceled => self.canceled_event(&key, req.comment)?,
            _ => {}
        }
        let mut payload = json!({"task_key":key,"attention_key":attention,"decision":req.decision});
        if let Some(comment) = req.comment {
            payload["comment"] = json!(comment);
        }
        self.event("attention.resolved", attention, &payload)?;
        let mut data = json!({"attention_key":attention,"task_key":key,"task_state":to});
        if to == TaskState::Delivered {
            let mode = GrantMode::HumanApproved;
            data["grant_key"] = json!(self.issue_human(&task.id, &key, mode, None, req.comment)?);
            data["grant_mode"] = json!(mode);
        }
        if let Some(sid) = pending {
            self.check_proven(&sid)?;
        }
        Ok(data)
    }
}
impl Store {
    pub fn accept_task(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        comment: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        crate::decisions::words(comment)?;
        let req = crate::submit::request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/accept",
            &json!({"comment":comment,"confirm":confirm}),
            &["comment", "confirm"],
        )?;
        self.write(req, |w| w.accept(key, comment))
    }
}

impl Write<'_> {
    fn accept(&self, key: &str, comment: &str) -> Result<Value, Error> {
        let task = self.evidence(key)?;
        if task.snapshot.question_open {
            return Err(Error::OpenQuestion);
        }
        if task.snapshot.active()
            && !task.snapshot.drift
            && task.snapshot.outcome() == TaskState::NeedsAttention
        {
            return Err(Error::ApproveInstead);
        }
        if !task.snapshot.can_accept() {
            return Err(Error::InvalidTransition);
        }
        let mut reasons = Vec::new();
        for (key, &(kind, status)) in task.keys.iter().zip(&task.snapshot.checks) {
            let (code, detail) = match (kind, status) {
                (CriterionKind::Human, _) => ("HUMAN_CRITERION", "No separate approval"),
                (_, Some(true)) => continue,
                (_, Some(false)) => ("GATE_FAILED", "Result did not pass"),
                (_, None) => ("MISSING_EVIDENCE", "No result"),
            };
            reasons.push(json!({"ac_key":key,"code":code,"detail":detail}));
        }
        let atn = self.open_attention(&task.id, key, reasons.clone())?;
        self.resolve_open(
            &task.id,
            Some(&atn),
            AttentionDecision::Approve,
            Some(comment),
        )?
        .ok_or(Error::Conflict)?;
        self.set_task_state(&task.id, TaskState::Delivered)?;
        self.event(
            "attention.resolved",
            &atn,
            &json!({"task_key":key,"attention_key":atn,"decision":"APPROVE","override":true,"comment":comment}),
        )?;
        let mode = GrantMode::HumanOverride;
        let grant = self.issue_human(&task.id, key, mode, Some(json!(reasons)), Some(comment))?;
        Ok(
            json!({"task_key":key,"attention_key":atn,"task_state":"DELIVERED","grant_key":grant,"grant_mode":mode}),
        )
    }
}

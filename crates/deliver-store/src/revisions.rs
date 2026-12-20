//! Approval and explicit drift resolution (REQ-DLV-005/006).
use crate::{Audit, Request, Response, Store, StoreError as Error, Write, write::IdTable};
use deliver_core::{
    canonical::canonical_digest,
    transition::{Action, Decision, RejectReason, ResolveInput, TaskSnapshot, transition},
    types::{AcKey, AtnKey, AttentionDecision, AttentionReason, SpecKey, TaskState},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashSet;

impl Store {
    pub fn approve_spec(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        rev: i64,
        confirm: bool,
        note: Option<&str>,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        if rev < 1 || spec.parse::<SpecKey>().is_err() {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/approve",
                path: json!({"slug":slug,"spec_key":spec,"rev":rev}),
                body: json!({"confirm":confirm,"note":note}),
            },
            |w| w.approve(spec, rev, note),
        )
    }

    /// Drift-only subset of attention resolution. Never authorize a grant here.
    #[allow(clippy::too_many_arguments)]
    pub fn resolve_drift(
        &self,
        audit: Audit<'_>,
        slug: &str,
        attention: &str,
        decision: AttentionDecision,
        confirm: bool,
        to_rev: Option<i64>,
        ac_keys: Option<&[&str]>,
        comment: Option<&str>,
        override_flag: Option<bool>,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        attention.parse::<AtnKey>().map_err(|_| Error::Validation)?;
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/attention/{attention_key}/resolve",
                path: json!({"slug":slug,"attention_key":attention}),
                body: json!({
                    "decision":decision,"confirm":confirm,"to_rev":to_rev,
                    "ac_keys":ac_keys,"comment":comment,"override":override_flag
                }),
            },
            |w| {
                let task = w.open_drift(attention)?;
                let ids = w.replacements(&task.latest_id, ac_keys.unwrap_or_default())?;
                // ac_keys is a complete replacement set, not a partial patch.
                let valid = ids.len() >= task.pin_count;
                let action = Action::ResolveAttention(ResolveInput {
                    decision,
                    confirmed: confirm,
                    override_flag,
                    comment_nonblank: comment.is_some_and(|s| !s.trim().is_empty()),
                    repin_fields_present: to_rev.is_some() || ac_keys.is_some(),
                    repin_to_latest_approved: to_rev == Some(task.latest_rev),
                    repin_ac_keys_valid: valid,
                });
                let to = match transition(&task.snapshot, action) {
                    Decision::Accepted { to, .. } => to,
                    Decision::Rejected { reasons } => return Err(rejection(reasons.first())),
                };
                w.resolve(&task, attention, decision, to, ids, comment)
            },
        )
    }
}

fn rejection(reason: Option<&RejectReason>) -> Error {
    use RejectReason::*;
    match reason {
        Some(ConfirmationRequired) => Error::ConfirmRequired,
        Some(
            RepinFieldsRequired
            | RepinFieldsOnNonRepin
            | RepinRequiresLatestApproved
            | RepinRequiresValidAcKeys
            | OverridePresentOnNonApprove,
        ) => Error::Validation,
        _ => Error::InvalidTransition,
    }
}

struct DriftTask {
    id: String,
    key: String,
    snapshot: TaskSnapshot,
    latest_id: String,
    latest_rev: i64,
    pin_count: usize,
}

fn digest(input: Value) -> Result<String, Error> {
    canonical_digest(&input)
        .map(|hash| hash.to_string())
        .map_err(|_| Error::InvalidData)
}

impl Write<'_> {
    // Recompute the draft only. Locked pins retain the canonical digests sealed
    // at their own approval. Read REAL directly, never via SQLite JSON text.
    fn seal_tree(&self, id: &str, content: &str) -> Result<String, Error> {
        let mut reqs = self.db.prepare(
            "SELECT id,lineage_id,title,body,project_id FROM requirements WHERE spec_rev_id=?
                ORDER BY lineage_id",
        )?;
        let mut rows = reqs.query([id])?;
        let mut pairs = Vec::new();
        while let Some(row) = rows.next()? {
            if row.get::<_, String>(4)? != self.project_id {
                return Err(Error::InvalidData);
            }
            let req: String = row.get(0)?;
            let title: String = row.get(2)?;
            let body: String = row.get(3)?;
            let mut refs = self.db.prepare_cached(
                "SELECT l.ref_id,f.project_id FROM requirement_refs l LEFT JOIN refs f ON
                f.id=l.ref_id WHERE l.requirement_id=? ORDER BY l.ref_id",
            )?;
            let mut links = refs.query([&req])?;
            let mut ids = Vec::new();
            while let Some(link) = links.next()? {
                if link.get::<_, String>(1)? != self.project_id {
                    return Err(Error::InvalidData);
                }
                ids.push(link.get::<_, String>(0)?);
            }
            let mut acs = self.db.prepare_cached(
                "SELECT lineage_id,kind,description,threshold,borderline_min,rule_json,project_id
                 FROM criteria WHERE requirement_id=? ORDER BY lineage_id",
            )?;
            let mut items = acs.query([&req])?;
            let mut rules = Vec::new();
            while let Some(ac) = items.next()? {
                if ac.get::<_, String>(6)? != self.project_id {
                    return Err(Error::InvalidData);
                }
                let description: String = ac.get(2)?;
                if description.trim().is_empty() {
                    return Err(Error::Validation);
                }
                let rule: Value = serde_json::from_str(&ac.get::<_, String>(5)?)
                    .map_err(|_| Error::InvalidData)?;
                rules.push(json!([
                    ac.get::<_, String>(0)?,
                    ac.get::<_, String>(1)?,
                    description,
                    ac.get::<_, Option<f64>>(3)?,
                    ac.get::<_, Option<f64>>(4)?,
                    rule
                ]));
            }
            if rules.is_empty() || title.trim().is_empty() || body.trim().is_empty() {
                return Err(Error::Validation);
            }
            let hash = digest(json!([title, body, ids, rules]))?;
            self.db.execute(
                "UPDATE requirements SET content_hash=? WHERE id=? AND project_id=?",
                params![hash, req, self.project_id],
            )?;
            pairs.push(json!([row.get::<_, String>(1)?, hash]));
        }
        if pairs.is_empty() || content.trim().is_empty() {
            return Err(Error::Validation);
        }
        digest(json!([content, pairs]))
    }

    fn approve(&self, spec: &str, rev: i64, note: Option<&str>) -> Result<Value, Error> {
        let (sid, id, status, content): (String, String, String, String) = self
            .db
            .query_row(
                "SELECT s.id,v.id,v.status,v.content FROM specs s JOIN spec_revisions v ON
                v.spec_id=s.id AND v.project_id=s.project_id
                WHERE s.project_id=? AND s.spec_key=? AND v.rev=?",
                params![self.project_id, spec, rev],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        if status != "DRAFT" {
            return Err(Error::InvalidTransition);
        }
        let hash = self.seal_tree(&id, &content)?;
        self.db.execute(
            "UPDATE spec_revisions SET status='SUPERSEDED' WHERE spec_id=? AND project_id=? AND
                status='APPROVED'",
            params![sid, self.project_id],
        )?;
        self.db.execute(
            "UPDATE spec_revisions SET
                status='APPROVED',content_hash=?,approved_at=?,approved_by=?,approval_note=? WHERE
                id=? AND status='DRAFT'",
            params![hash, self.now, self.audit.actor, note, id],
        )?;

        // Snapshot before updating tasks: never scan a table while moving its rows.
        let mut q = self.db.prepare(
            "SELECT t.id,t.task_key,t.state,t.spec_rev_id,t.spec_drift_flag OR v.content<>?1,
                v.project_id=t.project_id AND v.spec_id=t.spec_id AND v.rev<?2 AND
                v.status='SUPERSEDED'
                FROM tasks t JOIN spec_revisions v ON v.id=t.spec_rev_id WHERE t.project_id=?3 AND
                t.spec_id=?4 ORDER BY t.id",
        )?;
        let pins = q
            .query_map(params![content, rev, self.project_id, sid], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, bool>(4)?,
                    r.get::<_, bool>(5)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut drifted = Vec::new();
        for (task, key, state, pin, flag, valid) in pins {
            match state.parse::<TaskState>().map_err(|_| Error::InvalidData)? {
                TaskState::Delivered | TaskState::Rejected | TaskState::Canceled => continue,
                _ => {}
            }
            if !valid {
                return Err(Error::InvalidData);
            }
            let (_, changed) = self.compare_pin(&task, &pin, &id)?;
            if flag || changed {
                self.flag_drift(&task, &key, spec, rev)?;
                drifted.push(key);
            }
        }
        let data = json!({"spec_key":spec,"rev":rev,"status":"APPROVED","drifted_tasks":drifted});
        self.event("spec.approved", spec, &data)?;
        Ok(data)
    }

    // Each requirement hash includes every criterion's lineage and parsed rule.
    // A missing counterpart is a change, not a reason to drop the old join.
    fn compare_pin(&self, task: &str, pin: &str, latest: &str) -> Result<(usize, bool), Error> {
        let (count, valid, changed): (i64, Option<bool>, Option<bool>) = self.db.query_row(
            "SELECT count(*),min(c.project_id IS ?1 AND r.project_id IS ?1 AND r.spec_rev_id IS
                ?2),
                max(n.content_hash IS NOT r.content_hash)
                FROM task_criteria tc LEFT JOIN criteria c ON c.id=tc.criterion_id
                LEFT JOIN requirements r ON r.id=c.requirement_id
                LEFT JOIN requirements n ON n.lineage_id=r.lineage_id AND n.spec_rev_id=?3 AND
                n.project_id=?1
                WHERE tc.task_id=?4",
            params![self.project_id, pin, latest, task],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if valid != Some(true) {
            return Err(Error::InvalidData);
        }
        Ok((
            usize::try_from(count).map_err(|_| Error::InvalidData)?,
            changed.ok_or(Error::InvalidData)?,
        ))
    }

    fn flag_drift(&self, task: &str, key: &str, spec: &str, rev: i64) -> Result<(), Error> {
        self.db.execute(
            "UPDATE tasks SET state='NEEDS_ATTENTION',spec_drift_flag=1,spec_drift_rev=?,
                updated_at=? WHERE id=? AND project_id=?",
            params![rev, self.now, task, self.project_id],
        )?;
        self.event(
            "spec.drift_detected",
            key,
            &json!({"task_key":key,"spec_key":spec,"rev":rev}),
        )?;
        let open: Option<(String, String, String)> = self
            .db
            .query_row(
                "SELECT project_id,atn_key,reasons_json FROM attention_items WHERE task_id=? AND
                status='OPEN'",
                [task],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let mut reasons =
            vec![json!({"code":"SPEC_DRIFT","detail":format!("{spec} revision {rev}")})];
        let (kind, atn) = if let Some((project, atn, raw)) = open {
            if project != self.project_id {
                return Err(Error::InvalidData);
            }
            for reason in
                serde_json::from_str::<Vec<Value>>(&raw).map_err(|_| Error::InvalidData)?
            {
                let code = reason["code"]
                    .as_str()
                    .ok_or(Error::InvalidData)?
                    .parse::<AttentionReason>()
                    .map_err(|_| Error::InvalidData)?;
                if code != AttentionReason::SpecDrift {
                    reasons.push(reason)
                }
            }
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
        Ok(())
    }

    fn replacements(&self, latest: &str, keys: &[&str]) -> Result<HashSet<String>, Error> {
        let mut query = self.db.prepare(
            "SELECT c.id FROM criteria c JOIN requirements r ON r.id=c.requirement_id
             WHERE r.spec_rev_id=? AND r.project_id=? AND c.project_id=r.project_id AND c.ac_key=?",
        )?;
        let mut ids = HashSet::new();
        for key in keys {
            key.parse::<AcKey>().map_err(|_| Error::Validation)?;
            let id = query
                .query_row(params![latest, self.project_id, key], |r| r.get(0))
                .optional()?
                .ok_or(Error::Validation)?;
            if !ids.insert(id) {
                return Err(Error::Validation);
            }
        }
        Ok(ids)
    }

    fn open_drift(&self, attention: &str) -> Result<DriftTask, Error> {
        let mut stmt = self.db.prepare(
            "SELECT a.status,t.id,t.task_key,t.state,t.risk,t.ambiguity_flag,t.spec_drift_flag,
                t.artifact_hash IS NOT NULL,t.claimed_by IS NOT NULL,t.spec_rev_id,v.id,v.rev
                FROM attention_items a JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id
                JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id
                JOIN spec_revisions p ON p.id=t.spec_rev_id AND p.spec_id=s.id AND
                p.project_id=s.project_id
                JOIN spec_revisions v ON v.spec_id=s.id AND v.project_id=s.project_id AND
                v.status='APPROVED'
                WHERE a.project_id=? AND a.atn_key=?",
        )?;
        let mut rows = stmt.query(params![self.project_id, attention])?;
        let r = rows.next()?.ok_or(Error::NotFound)?;
        if r.get::<_, String>(0)? != "OPEN" {
            return Err(Error::Conflict);
        }
        if !r.get::<_, bool>(6)? {
            return Err(Error::InvalidTransition);
        }
        let id: String = r.get(1)?;
        let pin: String = r.get(9)?;
        let latest_id: String = r.get(10)?;
        if latest_id == pin {
            return Err(Error::InvalidData);
        }
        let (pin_count, _) = self.compare_pin(&id, &pin, &latest_id)?;
        Ok(DriftTask {
            id,
            key: r.get(2)?,
            latest_id,
            latest_rev: r.get(11)?,
            pin_count,
            snapshot: TaskSnapshot {
                state: r
                    .get::<_, String>(3)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                risk: r
                    .get::<_, String>(4)?
                    .parse()
                    .map_err(|_| Error::InvalidData)?,
                ambiguity_flag: r.get(5)?,
                drift_flag: true,
                artifact_bound: r.get(7)?,
                claimed: r.get(8)?,
                // Neither allowed drift decision depends on gate evidence or the DAG.
                criteria: vec![],
                proofs: vec![],
                dependencies_delivered: false,
            },
        })
    }

    fn resolve(
        &self,
        task: &DriftTask,
        attention: &str,
        decision: AttentionDecision,
        to: TaskState,
        ids: HashSet<String>,
        comment: Option<&str>,
    ) -> Result<Value, Error> {
        let resolved = self.db.execute(
            "UPDATE attention_items SET
                status='RESOLVED',decision=?,comment=?,resolved_by=?,resolved_src=?,resolved_at=?
                WHERE project_id=? AND atn_key=? AND status='OPEN'",
            params![
                decision.to_string(),
                comment,
                self.audit.actor,
                self.audit.source.to_string(),
                self.now,
                self.project_id,
                attention
            ],
        )?;
        if resolved != 1 {
            return Err(Error::Conflict);
        }
        match to {
            TaskState::Draft => {
                let mut q = self.db.prepare(
                    "SELECT att_key,project_id FROM attestations
                     WHERE task_id=? AND voided_at IS NULL ORDER BY id",
                )?;
                let receipts = q
                    .query_map([&task.id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                for (key, project) in receipts {
                    if project != self.project_id {
                        return Err(Error::InvalidData);
                    }
                    self.event(
                        "attestation.voided",
                        &key,
                        &json!({"task_key":task.key,"void_reason":"REPIN_SPEC"}),
                    )?;
                }
                // task_rebind voids active receipts exactly once on the pin change.
                self.db.execute(
                    "UPDATE tasks SET spec_rev_id=?,state='DRAFT',claimed_by=NULL,
                     artifact_uri=NULL,artifact_hash=NULL,spec_drift_flag=0,spec_drift_rev=NULL,
                     updated_at=? WHERE id=? AND project_id=?",
                    params![task.latest_id, self.now, task.id, self.project_id],
                )?;
                self.db
                    .execute("DELETE FROM task_criteria WHERE task_id=?", [&task.id])?;
                for id in ids {
                    self.db.execute(
                        "INSERT INTO task_criteria(task_id,criterion_id) VALUES(?,?)",
                        params![task.id, id],
                    )?;
                }
            }
            TaskState::Canceled => {
                self.db.execute(
                    "UPDATE tasks SET state='CANCELED',updated_at=? WHERE id=? AND project_id=?",
                    params![self.now, task.id, self.project_id],
                )?;
                self.event("task.canceled", &task.key, &json!({"task_key":task.key}))?;
            }
            _ => return Err(Error::InvalidTransition),
        }
        self.event(
            "attention.resolved",
            attention,
            &json!({"task_key":task.key,"decision":decision,"override":false}),
        )?;
        Ok(json!({"attention_key":attention,"task_key":task.key,"task_state":to}))
    }
}

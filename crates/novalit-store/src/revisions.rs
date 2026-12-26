//! Approval and explicit drift resolution (REQ-DLV-005/006).
use crate::{Audit, Request, Response, Store, StoreError as Error, Write};
use novalit_core::{
    canonical::canonical_digest,
    types::{AcKey, AttentionDecision, SpecKey, TaskState},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashSet;

impl Store {
    pub fn spec_impact(&self, slug: &str, spec: &str, rev: i64) -> Result<Value, Error> {
        if rev < 1 || spec.parse::<SpecKey>().is_err() {
            return Err(Error::Validation);
        }
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project: String = tx
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |row| {
                row.get(0)
            })
            .optional()?
            .ok_or(Error::NotFound)?;
        let plan = Approval {
            db: &tx,
            project_id: &project,
        }
        .plan(spec, rev)?;
        let tasks: Vec<_> = plan
            .affected
            .into_iter()
            .map(|t| json!({"task_key":t.key,"title":t.title,"state":t.state,"rev":t.rev}))
            .collect();
        Ok(json!({"spec_key":spec,"rev":rev,"affected_tasks":tasks}))
    }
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
    ) -> Result<Response, Error> {
        let req = crate::ResolveRequest {
            decision,
            confirm,
            comment,
            to_rev,
            ac_keys,
        };
        self.write(req.request(audit, slug, attention)?, |w| {
            let task = w.open_drift(attention)?;
            if decision == AttentionDecision::Cancel && to_rev.is_none() && ac_keys.is_none() {
                return w.resolve(
                    &task,
                    attention,
                    decision,
                    TaskState::Canceled,
                    HashSet::new(),
                    comment,
                );
            }
            if decision != AttentionDecision::RepinSpec {
                return Err(Error::InvalidTransition);
            }
            let ids = w.replacements(&task.latest_id, ac_keys.unwrap_or_default())?;
            // ac_keys is a complete replacement set, not a partial patch.
            let valid = ids.len() >= task.pin_count;
            if decision != AttentionDecision::RepinSpec || to_rev != Some(task.latest_rev) || !valid
            {
                return Err(Error::Validation);
            }
            let to = TaskState::Open;
            w.resolve(&task, attention, decision, to, ids, comment)
        })
    }
}

struct DriftTask {
    id: String,
    key: String,
    latest_id: String,
    latest_rev: i64,
    pin_count: usize,
}

fn digest(input: Value) -> Result<String, Error> {
    canonical_digest(&input)
        .map(|hash| hash.to_string())
        .map_err(|_| Error::InvalidData)
}

struct Approval<'a> {
    db: &'a rusqlite::Connection,
    project_id: &'a str,
}

struct DraftHashes {
    revision: String,
    // lineage -> (draft requirement id, computed hash)
    requirements: std::collections::HashMap<String, (String, String)>,
}

struct AffectedTask {
    id: String,
    key: String,
    title: String,
    state: String,
    rev: i64,
}
struct Plan {
    sid: String,
    id: String,
    hashes: DraftHashes,
    affected: Vec<AffectedTask>,
}

impl Approval<'_> {
    // Recompute the draft only. Locked pins retain the canonical digests sealed
    // at their own approval. Read REAL directly, never via SQLite JSON text.
    fn hash_tree(&self, id: &str, content: &str) -> Result<DraftHashes, Error> {
        let mut reqs = self.db.prepare(
            "SELECT id,lineage_id,title,body,project_id FROM requirements WHERE spec_rev_id=?
                ORDER BY lineage_id",
        )?;
        let mut rows = reqs.query([id])?;
        let mut pairs = Vec::new();
        let mut requirements = std::collections::HashMap::new();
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
            let lineage: String = row.get(1)?;
            pairs.push(json!([lineage, hash]));
            requirements.insert(lineage, (req, hash));
        }
        if pairs.is_empty() || content.trim().is_empty() {
            return Err(Error::Validation);
        }
        Ok(DraftHashes {
            revision: digest(json!([content, pairs]))?,
            requirements,
        })
    }

    // Both callers compare before sealing the draft or superseding the previous approval.
    fn plan(&self, spec: &str, rev: i64) -> Result<Plan, Error> {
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
        if status == "SUPERSEDED" {
            let replacement: Option<i64> = self
                .db
                .query_row(
                    "SELECT (SELECT max(n.rev) FROM spec_revisions n WHERE n.spec_id=v.spec_id)
                     FROM spec_revisions v WHERE v.id=? AND v.approved_at IS NULL",
                    [&id],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(next) = replacement {
                return Err(Error::ReplacedDraft(next));
            }
        }
        if status != "DRAFT"
            || self.db.query_row(
                "SELECT proposal->>'state'='REJECTED' FROM revision_proposals WHERE id=?",
                [&id],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Err(Error::InvalidTransition);
        }

        let hashes = self.hash_tree(&id, &content)?;
        let mut q=self.db.prepare(
            "SELECT t.id,t.task_key,t.title,t.public_state,v.rev,t.spec_drift_flag OR v.content<>?1,
                v.project_id=t.project_id AND v.spec_id=t.spec_id AND v.rev<?2 AND
                v.status IN ('APPROVED','SUPERSEDED'),r.lineage_id,r.content_hash
             FROM current_tasks t JOIN spec_revisions v ON v.id=t.spec_rev_id
             LEFT JOIN task_criteria tc ON tc.task_id=t.id
             LEFT JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
             LEFT JOIN requirements r ON r.id=c.requirement_id AND r.project_id=t.project_id AND r.spec_rev_id=v.id
             WHERE t.project_id=?3 AND t.spec_id=?4 AND t.state NOT IN ('DELIVERED','REJECTED','CANCELED')
             ORDER BY t.id")?;
        let mut rows = q.query(params![content, rev, self.project_id, sid])?;
        let mut affected: Vec<AffectedTask> = Vec::new();
        while let Some(row) = rows.next()? {
            if !row.get::<_, bool>(6)? {
                return Err(Error::InvalidData);
            }
            let lineage = row.get::<_, Option<String>>(7)?.ok_or(Error::InvalidData)?;
            let old: String = row.get(8)?;
            let changed = hashes
                .requirements
                .get(&lineage)
                .is_none_or(|(_, hash)| *hash != old);
            let task: String = row.get(0)?;
            if (row.get::<_, bool>(5)? || changed) && affected.last().is_none_or(|t| t.id != task) {
                affected.push(AffectedTask {
                    id: task,
                    key: row.get(1)?,
                    title: row.get(2)?,
                    state: row.get(3)?,
                    rev: row.get(4)?,
                });
            }
        }
        Ok(Plan {
            sid,
            id,
            hashes,
            affected,
        })
    }
}

impl Write<'_> {
    pub(crate) fn proposable(&self, spec: &str, rev: i64) -> Result<String, Error> {
        let plan = Approval {
            db: self.db,
            project_id: &self.project_id,
        }
        .plan(spec, rev)?;
        if self.db.query_row(
            "SELECT proposal->>'state'='PROPOSED' FROM revision_proposals WHERE id=?",
            [&plan.id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::InvalidTransition);
        }
        Ok(plan.id)
    }

    fn approve(&self, spec: &str, rev: i64, note: Option<&str>) -> Result<Value, Error> {
        let Plan {
            sid,
            id,
            hashes,
            affected,
        } = Approval {
            db: self.db,
            project_id: &self.project_id,
        }
        .plan(spec, rev)?;
        for (req, hash) in hashes.requirements.values() {
            self.db.execute(
                "UPDATE requirements SET content_hash=? WHERE id=? AND project_id=?",
                params![hash, req, self.project_id],
            )?;
        }
        self.db.execute(
            "UPDATE spec_revisions SET status='SUPERSEDED' WHERE spec_id=? AND project_id=? AND
                status='APPROVED'",
            params![sid, self.project_id],
        )?;
        self.db.execute(
            "UPDATE spec_revisions SET
                status='APPROVED',content_hash=?,approved_at=?,approved_by=?,approval_note=? WHERE
                id=? AND status='DRAFT'",
            params![hashes.revision, self.now, self.audit.actor, note, id],
        )?;

        let mut drifted = Vec::new();
        for task in affected {
            self.flag_drift(&task.id, &task.key, spec, rev)?;
            drifted.push(task.key);
        }
        let data = json!({"spec_key":spec,"rev":rev,"status":"APPROVED","drifted_tasks":drifted});
        let mut event = data.clone();
        if let Some(note) = note {
            event["comment"] = json!(note);
        }
        self.event("spec.approved", spec, &event)?;
        self.check_proven(&sid)?;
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
        self.open_attention(
            task,
            key,
            vec![json!({"code":"SPEC_DRIFT","detail":format!("{spec} revision {rev}")})],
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
            "SELECT a.status,t.id,t.task_key,t.spec_drift_flag,
                t.spec_rev_id,v.id,v.rev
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
        if !r.get::<_, bool>(3)? {
            return Err(Error::InvalidTransition);
        }
        let id: String = r.get(1)?;
        let pin: String = r.get(4)?;
        let latest_id: String = r.get(5)?;
        if latest_id == pin {
            return Err(Error::InvalidData);
        }
        let (pin_count, _) = self.compare_pin(&id, &pin, &latest_id)?;
        Ok(DriftTask {
            id,
            key: r.get(2)?,
            latest_id,
            latest_rev: r.get(6)?,
            pin_count,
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
        let pending = self.pending_spec(&task.id)?;
        self.resolve_open(&task.id, Some(attention), decision, comment)?
            .ok_or(Error::Conflict)?;
        match to {
            TaskState::Open => {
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
                self.canceled_event(&task.key, comment)?;
            }
            _ => return Err(Error::InvalidTransition),
        }
        self.event(
            "attention.resolved",
            attention,
            &json!({"task_key":task.key,"attention_key":attention,"decision":decision,"override":false,"comment":comment}),
        )?;
        if let Some(sid) = pending {
            self.check_proven(&sid)?;
        }
        Ok(json!({"attention_key":attention,"task_key":task.key,"task_state":to}))
    }
}

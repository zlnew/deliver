//! One snapshot and two bulk reads for the entire page, including any
//! approved revisions behind drafts. No derived state is stored.
use crate::StoreError as Error;
use novalit_core::proof::{self, Evidence, Proof};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::collections::HashMap;

// Current requests cover all HUMAN checks. Older ones can name a single key.
pub(crate) const HUMAN_YES: &str = "g.mode='HUMAN_APPROVED' AND EXISTS (
  SELECT 1 FROM attention_items i, json_each(i.reasons_json) reason
  WHERE i.project_id=t.project_id AND i.task_id=t.id AND i.status='RESOLVED'
    AND i.decision='APPROVE' AND reason.value->>'code'='HUMAN_CRITERION'
    AND coalesce(reason.value->>'ac_key',c.ac_key)=c.ac_key)";

#[derive(Default)]
struct Requirement {
    key: String,
    title: String,
    checks: Vec<String>,
}

#[derive(Default)]
struct Revision {
    reqs: Vec<Requirement>,
    approved: Option<(String, i64)>,
}

impl Revision {
    fn render(&self, proofs: &HashMap<String, Proof>) -> (Value, Value) {
        let mut done = 0;
        let mut rows = vec![];
        for req in &self.reqs {
            let states: Vec<_> = req.checks.iter().map(|id| proofs[id]).collect();
            let state = proof::requirement(&states);
            if state == Proof::Proven {
                done += 1;
            }
            rows.push(json!({"req_key":req.key,"title":req.title,"proof":state}));
        }
        (json!({"done":done,"total":rows.len()}), Value::Array(rows))
    }
}

pub(crate) fn annotate(
    db: &Connection,
    project: &str,
    specs: &mut [&mut Value],
) -> Result<(), Error> {
    if specs.is_empty() {
        return Ok(());
    }
    let ids: Vec<_> = specs.iter().map(|v| &v["id"]).collect();
    let ids = json!(ids).to_string();
    let mut revisions = HashMap::<String, Revision>::new();
    let mut checks = HashMap::<String, (bool, Vec<Evidence>)>::new();
    let mut stmt = db.prepare(
        "WITH targets AS (
            SELECT v.id, a.id approved, a.rev approved_rev,
                   v.status='DRAFT' OR (v.status='SUPERSEDED' AND v.approved_at IS NULL) draft
            FROM spec_revisions v
            LEFT JOIN spec_revisions a ON v.status='DRAFT' AND a.spec_id=v.spec_id
              AND a.project_id=v.project_id AND a.status='APPROVED'
            WHERE v.project_id=?1 AND v.id IN (SELECT value FROM json_each(?2))
         ), selected AS (
            SELECT * FROM targets UNION ALL
            SELECT approved,NULL,NULL,0 FROM targets WHERE approved IS NOT NULL
         )
         SELECT v.id,v.approved,v.approved_rev,r.req_key,r.title,c.id,v.draft
         FROM selected v LEFT JOIN requirements r ON r.spec_rev_id=v.id AND r.project_id=?1
         LEFT JOIN criteria c ON c.requirement_id=r.id AND c.project_id=?1
         ORDER BY v.id,r.id,c.id",
    )?;
    let mut rows = stmt.query(params![project, ids])?;
    while let Some(row) = rows.next()? {
        let rev = revisions.entry(row.get(0)?).or_default();
        rev.approved = row.get::<_, Option<String>>(1)?.zip(row.get(2)?);
        let Some(key) = row.get::<_, Option<String>>(3)? else {
            continue;
        };
        if rev.reqs.last().is_none_or(|r| r.key != key) {
            rev.reqs.push(Requirement {
                key,
                title: row.get(4)?,
                checks: vec![],
            });
        }
        if let Some(id) = row.get::<_, Option<String>>(5)? {
            rev.reqs
                .last_mut()
                .ok_or(Error::InvalidData)?
                .checks
                .push(id.clone());
            checks.insert(id, (row.get(6)?, vec![]));
        }
    }
    let selected: Vec<_> = revisions.keys().collect();
    // Compare raw criteria before mapping old EVAL and SPEC kinds to PROOF.
    // The grant sequence breaks timestamp ties. A receipt outside the sealed
    // set cannot prove delivery, even if it happens to match the hash.
    let mut stmt=db.prepare(&format!(
        "WITH target AS MATERIALIZED (
          SELECT v.spec_id,v.rev,c.id,c.lineage_id,c.kind,c.description,c.threshold,
                 c.borderline_min,r.title,r.body
          FROM spec_revisions v JOIN requirements r ON r.spec_rev_id=v.id
          JOIN criteria c ON c.requirement_id=r.id
          WHERE v.id IN (SELECT value FROM json_each(?2)) AND v.project_id=?1
            AND r.project_id=?1 AND c.project_id=?1
        )
        SELECT x.id,t.public_state,cast(substr(g.grant_key,5) AS INTEGER),
          CASE WHEN c.kind='HUMAN' THEN CASE WHEN t.public_state='DELIVERED' THEN {HUMAN_YES} END
               WHEN t.public_state='DELIVERED' THEN EXISTS (
                 SELECT 1 FROM json_each(g.attestation_ids) j JOIN attestations sealed ON sealed.id=j.value
                 WHERE sealed.task_id=t.id AND sealed.project_id=t.project_id AND sealed.criterion_id=c.id
                 AND sealed.artifact_hash=g.artifact_hash AND sealed.status='PASS')
               ELSE a.status='PASS' END
        FROM current_tasks t JOIN spec_revisions v ON v.id=t.spec_rev_id AND v.spec_id=t.spec_id
        JOIN task_criteria tc ON tc.task_id=t.id
        JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
        JOIN requirements r ON r.id=c.requirement_id AND r.spec_rev_id=v.id AND r.project_id=t.project_id
        JOIN target x ON x.lineage_id=c.lineage_id AND x.spec_id=v.spec_id AND x.rev>=v.rev
          AND x.kind=c.kind AND x.description=c.description AND x.threshold IS c.threshold
          AND x.borderline_min IS c.borderline_min AND x.title=r.title AND x.body=r.body
        LEFT JOIN attestations a ON a.task_id=t.id AND a.criterion_id=c.id AND a.project_id=t.project_id
          AND a.artifact_hash=t.artifact_hash AND a.voided_at IS NULL
        LEFT JOIN delivery_grants g ON g.task_id=t.id AND g.project_id=t.project_id AND g.spec_rev_id=v.id
        WHERE t.project_id=?1 AND v.project_id=?1 AND t.public_state IN ('OPEN','NEEDS_ATTENTION','DELIVERED')"))?;
    let mut rows = stmt.query(params![project, json!(selected).to_string()])?;
    while let Some(row) = rows.next()? {
        let passed = row.get::<_, Option<bool>>(3)?;
        let item = if row.get::<_, String>(1)? == "DELIVERED" {
            // An old terminal row without a sealed grant cannot prove a check.
            match row.get::<_, Option<i64>>(2)? {
                Some(record) => Evidence::Delivered {
                    record,
                    passed: passed == Some(true),
                },
                None => Evidence::Open { failed: false },
            }
        } else {
            Evidence::Open {
                failed: passed == Some(false),
            }
        };
        let (_, work) = checks
            .get_mut(&row.get::<_, String>(0)?)
            .ok_or(Error::InvalidData)?;
        work.push(item);
    }
    let proofs = checks
        .into_iter()
        .map(|(id, (draft, items))| (id, proof::check(draft, items)))
        .collect();
    for spec in specs {
        let rev = revisions
            .get(spec["id"].as_str().ok_or(Error::InvalidData)?)
            .ok_or(Error::InvalidData)?;
        let (counts, summary) = rev.render(&proofs);
        spec["proven"] = counts;
        if spec["status"] == "DRAFT" {
            spec["approved"] = match &rev.approved {
                None => Value::Null,
                Some((id, n)) => json!({"rev":n,"proven":revisions[id].render(&proofs).0}),
            };
        }
        if let Some(reqs) = spec["reqs"].as_array_mut() {
            for (i, req) in reqs.iter_mut().enumerate() {
                req["proof"] = summary[i]["proof"].clone();
                for ac in req["criteria"].as_array_mut().ok_or(Error::InvalidData)? {
                    ac["proof"] = json!(
                        proofs
                            .get(ac["id"].as_str().ok_or(Error::InvalidData)?)
                            .ok_or(Error::InvalidData)?
                    );
                }
            }
        } else {
            spec["reqs"] = summary;
        }
    }
    Ok(())
}

impl crate::Write<'_> {
    // A task can still contribute to a later revision. Use exactly the same
    // proof as the read projection, including blockers from overlapping work.
    fn approved_proof(&self, spec_id: &str) -> Result<Option<(String, i64, bool)>, Error> {
        use rusqlite::OptionalExtension;
        let Some((key, id, rev)) = self
            .db
            .query_row(
                "SELECT s.spec_key,v.id,v.rev FROM specs s JOIN spec_revisions v
             ON v.spec_id=s.id AND v.project_id=s.project_id
             WHERE s.project_id=? AND s.id=? AND v.status='APPROVED'
             AND NOT EXISTS (SELECT 1 FROM events e WHERE e.project_id=s.project_id
               AND e.type='spec.proven' AND e.entity_key=s.spec_key AND e.payload->>'rev'=v.rev)",
                params![self.project_id, spec_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?
        else {
            return Ok(None);
        };
        let mut spec = json!({"id":id,"status":"APPROVED"});
        annotate(self.db, &self.project_id, &mut [&mut spec])?;
        let counts = &spec["proven"];
        Ok(Some((
            key,
            rev,
            counts["total"] != 0 && counts["done"] == counts["total"],
        )))
    }

    pub(crate) fn check_proven(&self, spec_id: &str) -> Result<(), Error> {
        if let Some((key, rev, true)) = self.approved_proof(spec_id)? {
            self.event("spec.proven", &key, &json!({"spec_key":key,"rev":rev}))?;
        }
        Ok(())
    }

    // Check before and after so an unrelated change cannot announce a
    // revision already fully proven before the database upgrade.
    pub(crate) fn pending_spec(&self, task: &str) -> Result<Option<String>, Error> {
        let sid: String = self.db.query_row(
            "SELECT spec_id FROM tasks WHERE id=? AND project_id=?",
            params![task, self.project_id],
            |r| r.get(0),
        )?;
        Ok(matches!(self.approved_proof(&sid)?, Some((_, _, false))).then_some(sid))
    }
}

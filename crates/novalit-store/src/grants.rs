//! Immutable delivery ledger. The grant counter, not row order or the
//! observed maximum, defines the boundary for a full verification.
use crate::{Store, StoreError as Error, Write, write::IdTable};
use novalit_core::{
    grant::{AttestationBinding, GENESIS, Grant, grant_hash, verify_through, verify_tip},
    types::{GrantMode, GrtKey},
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};
use std::str::FromStr;

fn parse<T: FromStr>(value: &str) -> Result<T, Error> {
    value.parse().map_err(|_| Error::InvalidData)
}

fn bindings(db: &Connection, project: &str, task: &str) -> Result<Vec<AttestationBinding>, Error> {
    let mut q = db.prepare_cached(
        "SELECT a.id,a.task_id,r.spec_rev_id,a.artifact_hash,
             a.project_id=t.project_id AND r.spec_rev_id=t.spec_rev_id AND tc.task_id IS NOT NULL
             AND a.artifact_hash=t.artifact_hash
             FROM attestations a JOIN tasks t ON t.id=a.task_id
             LEFT JOIN task_criteria tc ON tc.task_id=t.id AND tc.criterion_id=a.criterion_id
             LEFT JOIN criteria c ON c.id=a.criterion_id AND c.project_id=t.project_id
             LEFT JOIN requirements r ON r.id=c.requirement_id AND r.project_id=t.project_id
             WHERE t.project_id=? AND t.id=? AND a.voided_at IS NULL ORDER BY a.id",
    )?;
    let mut rows = q.query(params![project, task])?;
    let mut proofs = Vec::new();
    while let Some(r) = rows.next()? {
        if r.get::<_, Option<bool>>(4)? != Some(true) {
            return Err(Error::InvalidData);
        }
        proofs.push(AttestationBinding {
            attestation_id: parse(&r.get::<_, String>(0)?)?,
            task_id: parse(&r.get::<_, String>(1)?)?,
            spec_rev_id: parse(&r.get::<_, String>(2)?)?,
            artifact_hash: parse(&r.get::<_, String>(3)?)?,
        });
    }
    Ok(proofs)
}

impl Write<'_> {
    pub(crate) fn issue_auto(&self, task: &str, key: &str) -> Result<String, Error> {
        self.issue(task, key, GrantMode::Auto, None, None)
    }

    pub(crate) fn issue_human(
        &self,
        task: &str,
        key: &str,
        mode: GrantMode,
        reasons: Option<Value>,
        comment: Option<&str>,
    ) -> Result<String, Error> {
        if mode == GrantMode::Auto {
            return Err(Error::InvalidData);
        }
        self.issue(task, key, mode, reasons, comment)
    }

    fn issue(
        &self,
        task: &str,
        key: &str,
        mode: GrantMode,
        override_reasons: Option<Value>,
        comment: Option<&str>,
    ) -> Result<String, Error> {
        let (pin, uri, hash, count): (String, String, String, i64) = self
            .db
            .query_row(
                "SELECT spec_rev_id,artifact_uri,artifact_hash,(SELECT count(*) FROM task_criteria
             WHERE task_id=tasks.id)
             FROM tasks WHERE id=? AND project_id=? AND state='DELIVERED' AND spec_drift_flag=0
             AND artifact_hash IS NOT NULL AND artifact_uri IS NOT NULL
             AND EXISTS (SELECT 1 FROM spec_revisions v WHERE v.id=tasks.spec_rev_id
             AND v.project_id=tasks.project_id AND v.spec_id=tasks.spec_id AND v.status<>'DRAFT')",
                params![task, self.project_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(Error::InvalidTransition)?;
        let proofs = bindings(self.db, &self.project_id, task)?;
        if count == 0 || (mode == GrantMode::Auto && proofs.len() as i64 != count) {
            return Err(Error::InvalidData);
        }
        let grant_key = self.allocate("GRT")?;
        let number: i64 = parse(grant_key.trim_start_matches("GRT-"))?;
        let prev_hash = if number == 1 {
            GENESIS.to_owned()
        } else {
            self.db
                .query_row(
                    "SELECT grant_hash FROM delivery_grants WHERE project_id=? AND grant_key=?",
                    params![self.project_id, format!("GRT-{:03}", number - 1)],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or(Error::Conflict)?
        };
        let id = self.next_id(IdTable::Grants)?;
        let grant = Grant {
            id: parse(&id)?,
            project_id: parse(&self.project_id)?,
            grant_key: parse(&grant_key)?,
            task_id: parse(task)?,
            spec_rev_id: parse(&pin)?,
            artifact_uri: uri,
            artifact_hash: parse(&hash)?,
            attestation_ids: proofs.into_iter().map(|p| p.attestation_id).collect(),
            mode,
            override_reasons,
            approved_by: (mode != GrantMode::Auto).then(|| self.audit.actor.to_owned()),
            prev_hash,
            // Excluded by grant_hash; only the computed digest is persisted.
            grant_hash: parse(&hash)?,
            issued_at: parse(&self.now)?,
        };
        let digest = grant_hash(&grant).map_err(|_| Error::InvalidData)?;
        if let Some(content) = crate::submit::stored_copy(self.db, task)? {
            crate::submit::check_copy("stored_copy", &hash, &content)?;
        }
        self.db.execute(
            "INSERT INTO delivery_grants(id,project_id,grant_key,task_id,spec_rev_id,
             artifact_uri,artifact_hash,attestation_ids,mode,override_reasons_json,approved_by,
             prev_hash,grant_hash,issued_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                id,
                self.project_id,
                grant_key,
                task,
                pin,
                grant.artifact_uri,
                hash,
                json!(grant.attestation_ids).to_string(),
                grant.mode.to_string(),
                grant.override_reasons.as_ref().map(Value::to_string),
                grant.approved_by,
                grant.prev_hash,
                digest.to_string(),
                self.now
            ],
        )?;
        let mut payload = json!({
            "task_key":key,
            "grant_key":grant_key,
            "mode":grant.mode,
            "artifact_hash":hash,
            "override_reasons_json":grant.override_reasons
        });
        if let Some(comment) = comment {
            payload["comment"] = json!(comment);
        }
        self.event("grant.issued", &grant_key, &payload)?;
        self.event("task.delivered", key, &payload)?;
        Ok(grant_key)
    }
}

fn decode(row: &Row<'_>, project: &str, key: &str) -> Result<Grant, Error> {
    if row.get::<_, Option<bool>>(12)? != Some(true) {
        return Err(Error::InvalidData);
    }
    let text = |i: usize| row.get::<_, String>(i);
    Ok(Grant {
        grant_key: parse(key)?,
        project_id: parse(project)?,
        id: parse(&text(1)?)?,
        task_id: parse(&text(2)?)?,
        spec_rev_id: parse(&text(3)?)?,
        artifact_uri: text(4)?,
        artifact_hash: parse(&text(5)?)?,
        attestation_ids: serde_json::from_str(&text(6)?).map_err(|_| Error::InvalidData)?,
        mode: parse(&text(7)?)?,
        override_reasons: row
            .get::<_, Option<String>>(8)?
            .map(|v| serde_json::from_str(&v))
            .transpose()
            .map_err(|_| Error::InvalidData)?,
        approved_by: row.get(9)?,
        prev_hash: text(10)?,
        grant_hash: parse(&text(11)?)?,
        issued_at: parse(&text(13)?)?,
    })
}

impl Store {
    /// Inner result is the verified count or the first broken human key.
    /// Read the counter, grants and active proof in a single WAL snapshot.
    pub fn verify_grants(
        &self,
        slug: &str,
        through: Option<&str>,
    ) -> Result<Result<usize, String>, Error> {
        let requested = through
            .map(str::parse::<GrtKey>)
            .transpose()
            .map_err(|_| Error::Validation)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let (project, tip): (String, i64) = tx
            .query_row(
                "SELECT p.id,coalesce(c.next_val-1,0) FROM projects p LEFT JOIN project_counters c
             ON c.project_id=p.id AND c.prefix='GRT' WHERE p.slug=?",
                [slug],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let mut stmt = tx.prepare(
            "SELECT g.grant_key,g.id,g.task_id,g.spec_rev_id,g.artifact_uri,g.artifact_hash,
             g.attestation_ids,g.mode,
             g.override_reasons_json,g.approved_by,g.prev_hash,g.grant_hash,
             v.status<>'DRAFT' AND t.state='DELIVERED' AND t.spec_drift_flag=0 AND t.spec_rev_id=g.spec_rev_id AND
             t.artifact_uri=g.artifact_uri AND t.artifact_hash=g.artifact_hash,
             g.issued_at FROM delivery_grants g LEFT JOIN tasks t ON t.id=g.task_id AND
             t.project_id=g.project_id LEFT JOIN spec_revisions v ON v.id=t.spec_rev_id
             AND v.spec_id=t.spec_id AND v.project_id=t.project_id
             WHERE g.project_id=? ORDER BY length(g.grant_key),g.grant_key",
        )?;
        let mut rows = stmt.query([&project])?;
        let mut grants = Vec::new();
        let mut proofs = Vec::new();
        let mut broken = None;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let n = grants.len() as i64 + 1;
            let expected = format!("GRT-{n:03}");
            if key != expected || n > tip {
                broken = Some(expected);
                break;
            }
            let loaded = decode(row, &project, &key).and_then(|mut g| {
                // The digest binds the set, not the JSON array's order or multiplicity.
                g.attestation_ids.sort();
                g.attestation_ids.dedup();
                let active = bindings(&tx, &project, &g.task_id.to_string())?;
                if !active
                    .iter()
                    .map(|p| &p.attestation_id)
                    .eq(g.attestation_ids.iter())
                {
                    return Err(Error::InvalidData);
                }
                proofs.extend(active);
                Ok(g)
            });
            match loaded {
                Ok(grant) => grants.push(grant),
                Err(Error::InvalidData) => {
                    broken = Some(key);
                    break;
                }
                Err(e) => return Err(e),
            }
            if through == Some(key.as_str()) {
                break;
            }
        }
        // Verify the well-formed prefix even if a later row failed decoding.
        // A valid prefix cannot hide an extra row beyond a lagging counter.
        let verified = if let Some(key) = &requested {
            verify_through(&grants, &proofs, key)
        } else if tip > 0 {
            verify_tip(&grants, &proofs, &parse(&format!("GRT-{tip:03}"))?)
        } else {
            return Ok(broken.map_or(Ok(0), Err));
        };
        let next = format!("GRT-{:03}", grants.len() + 1);
        Ok(match verified {
            Err(b) => Err(b
                .grant_key
                .map(|k| k.to_string())
                .filter(|k| (k.len(), k) < (next.len(), &next))
                .unwrap_or(next)),
            Ok(v) => broken.map_or(Ok(v.verified_count), Err),
        })
    }
}

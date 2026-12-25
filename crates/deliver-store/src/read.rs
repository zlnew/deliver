//! Snapshot-consistent read projections (REST §§2–3, TASK-016).
//!
//! Every function here is read-only: one read transaction on a read
//! connection, no events, counters or idempotency rows. Lists are paged by
//! exclusive ULID seek (`WHERE id > last ORDER BY id LIMIT n+1`) with the
//! shared cursor bound to (project, route path, normalized filters).
//! Projects, refs and single-spec reads already live in
//! `projects.rs`/`refs.rs`/`drafts.rs` and are not duplicated here.
use crate::{Store, StoreError as Error};
use deliver_core::{
    cursor::{self, Binding, Cursor},
    types::{AtnKey, AttentionStatus, GrtKey, ProjectId, RiskLevel, SpecKey, TaskKey, TaskState},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

const SPECS: &str = "/api/v1/projects/{slug}/specs";
const TASKS: &str = "/api/v1/projects/{slug}/tasks";
const ATTESTATIONS: &str = "/api/v1/projects/{slug}/tasks/{task_key}/attestations";
const ATTENTION: &str = "/api/v1/projects/{slug}/attention";
const GRANTS: &str = "/api/v1/projects/{slug}/grants";
const EVENTS: &str = "/api/v1/projects/{slug}/events";

// One expression shared by lists and details. MIN takes the highest priority
// per kind; a void only counts when there is no active result for that pin.
macro_rules! with_gates {
    ($fields:literal) => {
        concat!("json_object('gates',json_patch(
        json_object('SPEC','NONE','DETERMINISTIC','NONE','EVAL','NONE','HUMAN','NONE'),
        (SELECT json_group_object(kind,substr(worst,2)) FROM (
          SELECT c.kind, min(CASE
            WHEN c.kind='HUMAN' THEN iif(g.id IS NULL,'5SIGN','7CLEAR')
            WHEN active.status='FAIL' THEN '1FAIL'
            WHEN active.status='BORDERLINE' THEN '4BORDERLINE'
            WHEN active.status='PASS' THEN '6PASS'
            WHEN EXISTS (SELECT 1 FROM attestations old WHERE old.task_id=t.id
              AND old.project_id=t.project_id AND old.criterion_id=c.id) THEN '2VOID'
            ELSE '3WAIT' END) AS worst
          FROM task_criteria tc JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
          LEFT JOIN attestations active ON active.task_id=t.id AND active.project_id=t.project_id
            AND active.criterion_id=c.id AND active.voided_at IS NULL
          LEFT JOIN delivery_grants g ON g.task_id=t.id AND g.project_id=t.project_id
          WHERE tc.task_id=t.id GROUP BY c.kind))),", $fields)
    };
}

const TASK_OBJECT: &str = with_gates!(
    "'id',t.id,'project',p.slug,'task_key',t.task_key,\
'spec_key',s.spec_key,'rev',v.rev,'title',t.title,'description',t.description,'risk',t.risk,\
'state',t.state,'target_uri',t.target_uri,'claimed_by',t.claimed_by,\
'artifact_uri',t.artifact_uri,'artifact_hash',t.artifact_hash,\
'ambiguity_flag',json(iif(t.ambiguity_flag,'true','false')),'ambiguity_note',t.ambiguity_note,\
'spec_drift_flag',json(iif(t.spec_drift_flag,'true','false')),'spec_drift_rev',t.spec_drift_rev,\
'created_at',t.created_at,'updated_at',t.updated_at)"
);

const ATT_OBJECT: &str = "json_object('id',a.id,'project',p.slug,'att_key',a.att_key,\
'task_key',t.task_key,'ac_key',c.ac_key,'artifact_hash',a.artifact_hash,'status',a.status,\
'score',a.score,'summary',a.evidence_summary,'evidence_uri',a.evidence_uri,\
'attestor',a.attestor,'source',a.source,'voided_at',a.voided_at,'void_reason',a.void_reason,\
'created_at',a.created_at)";

const ATN_OBJECT: &str = with_gates!(
    "'task_title',t.title,'id',a.id,'project',p.slug,'attention_key',a.atn_key,\
'task_key',t.task_key,'reasons',json(a.reasons_json),'status',a.status,'decision',a.decision,\
'comment',a.comment,'resolved_by',a.resolved_by,'resolved_src',a.resolved_src,\
'resolved_at',a.resolved_at,'created_at',a.created_at)"
);

const GRANT_OBJECT: &str = "json_object('id',g.id,'project_id',g.project_id,'project',p.slug,\
'grant_key',g.grant_key,'task_id',g.task_id,'task_key',t.task_key,'spec_rev_id',g.spec_rev_id,\
'spec_key',s.spec_key,'rev',v.rev,'artifact_uri',g.artifact_uri,'artifact_hash',g.artifact_hash,\
'attestation_ids',json(g.attestation_ids),'mode',g.mode,\
'override_reasons_json',json(g.override_reasons_json),'approved_by',g.approved_by,\
'prev_hash',g.prev_hash,'grant_hash',g.grant_hash,'issued_at',g.issued_at)";

fn validate_slug(slug: &str) -> Result<(), Error> {
    if slug.len() > 63
        || !slug.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        || !slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(Error::Validation);
    }
    Ok(())
}

fn page_limit(limit: Option<u16>) -> Result<usize, Error> {
    let limit = limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(Error::Validation);
    }
    Ok(usize::from(limit))
}

fn decode_cursor<'a>(
    token: Option<&'a str>,
    binding: Binding<'a>,
) -> Result<Option<Cursor>, Error> {
    token
        .map(|t| cursor::decode(t, binding))
        .transpose()
        .map_err(|_| Error::Validation)
}

/// `rows` are (paging id, wire object) pairs fetched with `LIMIT n+1`.
fn finish_page(
    mut rows: Vec<(String, Value)>,
    limit: usize,
    binding: Binding<'_>,
    collection: &str,
    slug: &str,
) -> Result<Value, Error> {
    let mut next = None;
    if rows.len() > limit {
        rows.truncate(limit);
        let last = rows.last().ok_or(Error::InvalidData)?;
        next = Some(cursor::encode(
            &Cursor::new(binding, &last.0).map_err(|_| Error::InvalidData)?,
        ));
    }
    let data: Vec<Value> = rows.into_iter().map(|(_, v)| v).collect();
    Ok(json!({"ok": true, "data": {collection: data},
              "meta": {"project": slug, "next_cursor": next}}))
}

fn project_id(db: &Connection, slug: &str) -> Result<String, Error> {
    db.query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)
}

fn parse_json(raw: String) -> Result<Value, Error> {
    serde_json::from_str(&raw).map_err(|_| Error::InvalidData)
}

fn object_rows(
    db: &Connection,
    sql: &str,
    args: &[&dyn rusqlite::ToSql],
) -> Result<Vec<(String, Value)>, Error> {
    let mut stmt = db.prepare(sql)?;
    let mut rows = stmt.query(args)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push((
            row.get::<_, String>(0)?,
            parse_json(row.get::<_, String>(1)?)?,
        ));
    }
    Ok(out)
}

fn one_object(
    db: &Connection,
    sql: &str,
    args: &[&dyn rusqlite::ToSql],
) -> Result<Option<Value>, Error> {
    let mut stmt = db.prepare(sql)?;
    let mut rows = stmt.query(args)?;
    match rows.next()? {
        Some(row) => Ok(Some(parse_json(row.get::<_, String>(0)?)?)),
        None => Ok(None),
    }
}

fn task_object(db: &Connection, project: &str, task_id: &str) -> Result<Value, Error> {
    let sql = format!(
        "SELECT {TASK_OBJECT} FROM tasks t JOIN projects p ON p.id=t.project_id \
         JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id \
         JOIN spec_revisions v ON v.id=t.spec_rev_id AND v.project_id=t.project_id \
         AND v.spec_id=s.id WHERE t.project_id=?1 AND t.id=?2"
    );
    one_object(db, &sql, &[&project, &task_id])?.ok_or(Error::InvalidData)
}

fn attestations(
    db: &Connection,
    project: &str,
    task_id: &str,
    include_voided: bool,
) -> Result<Vec<Value>, Error> {
    let sql = format!(
        "SELECT {ATT_OBJECT} FROM attestations a JOIN projects p ON p.id=a.project_id \
         JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id \
         JOIN criteria c ON c.id=a.criterion_id AND c.project_id=a.project_id \
         WHERE a.project_id=?1 AND a.task_id=?2 AND (?3 OR a.voided_at IS NULL) ORDER BY a.id"
    );
    let mut stmt = db.prepare(&sql)?;
    let mut rows = stmt.query(params![project, task_id, include_voided])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(parse_json(row.get::<_, String>(0)?)?);
    }
    Ok(out)
}

fn attention_object(db: &Connection, project: &str, id: &str) -> Result<Value, Error> {
    let sql = format!(
        "SELECT {ATN_OBJECT} FROM attention_items a JOIN projects p ON p.id=a.project_id \
         JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id \
         WHERE a.project_id=?1 AND a.id=?2"
    );
    one_object(db, &sql, &[&project, &id])?.ok_or(Error::InvalidData)
}

fn grant_object(db: &Connection, project: &str, grant_id: &str) -> Result<Value, Error> {
    let sql = format!(
        "SELECT {GRANT_OBJECT} FROM delivery_grants g JOIN projects p ON p.id=g.project_id \
         JOIN tasks t ON t.id=g.task_id AND t.project_id=g.project_id \
         JOIN spec_revisions v ON v.id=g.spec_rev_id AND v.project_id=g.project_id \
         JOIN specs s ON s.id=v.spec_id AND s.project_id=v.project_id \
         WHERE g.project_id=?1 AND g.id=?2"
    );
    one_object(db, &sql, &[&project, &grant_id])?.ok_or(Error::InvalidData)
}

fn task_criteria(db: &Connection, task_id: &str) -> Result<Vec<Value>, Error> {
    // Gate order: SPEC -> DETERMINISTIC -> EVAL -> HUMAN, then AC key.
    let mut stmt = db.prepare(
        "SELECT json_object('project',p.slug,'id',c.id,'req_key',r.req_key,\
         'lineage_id',c.lineage_id,'ac_key',c.ac_key,'kind',c.kind,\
         'description',c.description,'created_at',c.created_at),\
         c.threshold,c.borderline_min,c.rule_json \
         FROM task_criteria tc JOIN criteria c ON c.id=tc.criterion_id \
         JOIN requirements r ON r.id=c.requirement_id \
         JOIN projects p ON p.id=c.project_id WHERE tc.task_id=?1 \
         ORDER BY CASE c.kind WHEN 'SPEC' THEN 0 WHEN 'DETERMINISTIC' THEN 1 \
         WHEN 'EVAL' THEN 2 ELSE 3 END, c.ac_key",
    )?;
    let mut rows = stmt.query([task_id])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item = parse_json(row.get::<_, String>(0)?)?;
        item["threshold"] = json!(row.get::<_, Option<f64>>(1)?);
        item["borderline_min"] = json!(row.get::<_, Option<f64>>(2)?);
        item["rule_json"] = parse_json(row.get::<_, String>(3)?)?;
        out.push(item);
    }
    Ok(out)
}

#[derive(Default)]
pub struct EventFilter<'a> {
    pub since: Option<&'a str>,
    pub order: Option<&'a str>,
    pub kind: Option<&'a str>,
    pub event_id: Option<&'a str>,
    pub q: Option<&'a str>,
}

fn normalize(q: &str) -> Result<String, Error> {
    if q.contains('\0') || q.chars().count() > 200 {
        return Err(Error::Validation);
    }
    let words = q
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    if words.is_empty() {
        return Err(Error::Validation);
    }
    Ok(words)
}

impl Store {
    /// Latest revision per spec, without nested reqs. Fields agree with
    /// [`Store::show_spec`] minus `reqs`. Paging id is the spec ULID.
    pub fn list_specs(
        &self,
        slug: &str,
        status: Option<&str>,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        validate_slug(slug)?;
        if status.is_some_and(|s| !matches!(s, "DRAFT" | "APPROVED" | "SUPERSEDED")) {
            return Err(Error::Validation);
        }
        let limit = page_limit(limit)?;
        let filters = json!({"status": status});
        let binding = Binding {
            project: Some(slug),
            path: SPECS,
            filters: &filters,
        };
        let cursor = decode_cursor(token, binding)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let sql = &format!(
            "SELECT s.id, json_object('revisions',{},'project',p.slug,'spec_key',s.spec_key,\
            'title',s.title,'id',v.id,'rev',v.rev,'status',v.status,'content',v.content,\
            'content_hash',v.content_hash,'approval_note',v.approval_note,\
            'approved_by',v.approved_by,'approved_at',v.approved_at,'created_by',v.created_by,\
            'created_at',v.created_at) \
            FROM specs s JOIN projects p ON p.id=s.project_id \
            JOIN spec_revisions v ON v.id=(SELECT id FROM spec_revisions WHERE spec_id=s.id \
            AND project_id=s.project_id ORDER BY rev DESC LIMIT 1) \
            WHERE s.project_id=?1 AND s.id>?2 AND (?3 IS NULL OR v.status=?3) \
            ORDER BY s.id LIMIT ?4",
            crate::drafts::REVISIONS
        );
        let rows = object_rows(&tx, sql, &[&project, &after, &status, &(limit as i64 + 1)])?;
        drop(tx);
        finish_page(rows, limit, binding, "specs", slug)
    }

    /// Flat task rows for one project, filtered by state/risk/spec_key.
    /// Nested expansions are omitted; see [`Store::show_task`].
    pub fn list_tasks(
        &self,
        slug: &str,
        state: Option<&str>,
        risk: Option<&str>,
        spec_key: Option<&str>,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        validate_slug(slug)?;
        if state.is_some_and(|s| s.parse::<TaskState>().is_err())
            || risk.is_some_and(|s| s.parse::<RiskLevel>().is_err())
            || spec_key.is_some_and(|s| s.parse::<SpecKey>().is_err())
        {
            return Err(Error::Validation);
        }
        let limit = page_limit(limit)?;
        let filters = json!({"state": state, "risk": risk, "spec_key": spec_key});
        let binding = Binding {
            project: Some(slug),
            path: TASKS,
            filters: &filters,
        };
        let cursor = decode_cursor(token, binding)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let sql = format!(
            "SELECT t.id, {TASK_OBJECT} FROM tasks t JOIN projects p ON p.id=t.project_id \
             JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id \
             JOIN spec_revisions v ON v.id=t.spec_rev_id AND v.project_id=t.project_id \
             AND v.spec_id=s.id \
             WHERE t.project_id=?1 AND t.id>?2 AND (?3 IS NULL OR t.state=?3) \
             AND (?4 IS NULL OR t.risk=?4) AND (?5 IS NULL OR s.spec_key=?5) \
             ORDER BY t.id LIMIT ?6"
        );
        let rows = object_rows(
            &tx,
            &sql,
            &[
                &project,
                &after,
                &state,
                &risk,
                &spec_key,
                &(limit as i64 + 1),
            ],
        )?;
        drop(tx);
        finish_page(rows, limit, binding, "tasks", slug)
    }

    /// Read the current binding and raw bytes in one snapshot, even on corruption.
    pub fn task_file(
        &self,
        slug: &str,
        key: &str,
        expected: Option<&str>,
    ) -> Result<(String, Vec<u8>), Error> {
        validate_slug(slug)?;
        key.parse::<TaskKey>().map_err(|_| Error::Validation)?;
        if let Some(h) = expected {
            h.parse::<deliver_core::canonical::Sha256Hex>()
                .map_err(|_| Error::Validation)?;
        }
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let (id, bound): (String, Option<String>) = tx
            .query_row(
                "SELECT id,artifact_hash FROM tasks WHERE project_id=? AND task_key=?",
                params![project, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        if expected.is_some() && expected != bound.as_deref() {
            return Err(Error::ArtifactHashMismatch);
        }
        Ok((
            bound.ok_or(Error::NotFound)?,
            crate::submit::stored_copy(&tx, &id)?.ok_or(Error::NotFound)?,
        ))
    }

    /// Task bundle: scalar fields plus depends_on, gate-ordered criteria,
    /// active attestations, the OPEN attention item (or null), the grant
    /// (or null) and missing machine gates. With no machine criteria the
    /// HUMAN keys are the missing gates (mirrors the triage oracle).
    pub fn show_task(&self, slug: &str, task_key: &str) -> Result<Value, Error> {
        validate_slug(slug)?;
        task_key.parse::<TaskKey>().map_err(|_| Error::Validation)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let task_id: String = tx
            .query_row(
                "SELECT id FROM tasks WHERE project_id=? AND task_key=?",
                params![project, task_key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let mut bundle = task_object(&tx, &project, &task_id)?;
        let (version, step): (Option<i64>, Option<String>) = tx.query_row(
            "SELECT f.version,t.step FROM tasks t LEFT JOIN flows f ON f.id=t.flow_id WHERE t.id=?",
            [&task_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        bundle["flags"] = json!(crate::steps::task_flags(&tx, &task_id)?);
        bundle["flow_version"] = json!(version);
        bundle["step"] = json!(step);
        bundle["holder"] = tx
            .query_row(
                "SELECT step,try,taken_by,until,progress,progress_at FROM task_steps
             WHERE task_id=? AND ended_at IS NULL",
                [&task_id],
                |r| {
                    Ok(json!({
                        "step": r.get::<_,String>(0)?,
                        "try": r.get::<_,u32>(1)?,
                        "name": r.get::<_,String>(2)?,
                        "until": r.get::<_,String>(3)?,
                        "progress": r.get::<_,Option<String>>(4)?,
                        "progress_at": r.get::<_,Option<String>>(5)?
                    }))
                },
            )
            .optional()?
            .unwrap_or(Value::Null);
        let history = tx
            .prepare(
                "SELECT step,try,taken_by,ltrim(answer,':'),note,taken_at,ended_at FROM task_steps
             WHERE task_id=? AND ended_at IS NOT NULL ORDER BY id DESC LIMIT 50",
            )?
            .query_map([&task_id], |r| {
                Ok(json!({
                    "step": r.get::<_,String>(0)?,
                    "try": r.get::<_,u32>(1)?,
                    "name": r.get::<_,String>(2)?,
                    "answer": r.get::<_,String>(3)?,
                    "note": r.get::<_,Option<String>>(4)?,
                    "taken_at": r.get::<_,String>(5)?,
                    "ended_at": r.get::<_,String>(6)?
                }))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        bundle["steps"] = Value::Array(history);

        bundle["file"] = if let Some(uri) = bundle["artifact_uri"].as_str() {
            crate::file::metadata(&tx, &project, &task_id, task_key, uri)?
        } else {
            Value::Null
        };
        let depends_on: Vec<String> = tx
            .prepare(
                "SELECT t.task_key FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_id \
                 WHERE d.task_id=? ORDER BY t.id",
            )?
            .query_map([&task_id], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        bundle["depends_on"] = json!(depends_on);
        let criteria = task_criteria(&tx, &task_id)?;
        let active = attestations(&tx, &project, &task_id, false)?;
        let artifact_hash = bundle["artifact_hash"].as_str().map(str::to_owned);
        let mut missing: Vec<Value> = Vec::new();
        let machine: Vec<&Value> = criteria.iter().filter(|c| c["kind"] != "HUMAN").collect();
        if machine.is_empty() {
            missing = criteria.iter().map(|c| c["ac_key"].clone()).collect();
        } else {
            for criterion in &machine {
                let ac = criterion["ac_key"].as_str().ok_or(Error::InvalidData)?;
                let fresh = active.iter().any(|a| {
                    a["ac_key"].as_str() == Some(ac)
                        && artifact_hash.as_deref() == a["artifact_hash"].as_str()
                });
                if !fresh {
                    missing.push(criterion["ac_key"].clone());
                }
            }
        }
        bundle["criteria"] = Value::Array(criteria);
        bundle["attestations"] = Value::Array(active);
        bundle["missing_gates"] = Value::Array(missing);
        let open: Option<String> = tx
            .query_row(
                "SELECT id FROM attention_items WHERE project_id=? AND task_id=? AND status='OPEN'",
                params![project, task_id],
                |r| r.get(0),
            )
            .optional()?;
        bundle["attention"] = match open {
            Some(id) => attention_object(&tx, &project, &id)?,
            None => Value::Null,
        };
        let grant: Option<String> = tx
            .query_row(
                "SELECT id FROM delivery_grants WHERE project_id=? AND task_id=?",
                params![project, task_id],
                |r| r.get(0),
            )
            .optional()?;
        bundle["grant"] = match grant {
            Some(id) => grant_object(&tx, &project, &id)?,
            None => Value::Null,
        };
        Ok(bundle)
    }

    /// Attestations for one task; voided rows included only on request.
    pub fn list_attestations(
        &self,
        slug: &str,
        task_key: &str,
        include_voided: bool,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        validate_slug(slug)?;
        task_key.parse::<TaskKey>().map_err(|_| Error::Validation)?;
        let limit = page_limit(limit)?;
        let filters = json!({"include_voided": include_voided, "task_key": task_key});
        let binding = Binding {
            project: Some(slug),
            path: ATTESTATIONS,
            filters: &filters,
        };
        let cursor = decode_cursor(token, binding)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let task_id: String = tx
            .query_row(
                "SELECT id FROM tasks WHERE project_id=? AND task_key=?",
                params![project, task_key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let sql = format!(
            "SELECT a.id, {ATT_OBJECT} FROM attestations a \
             JOIN projects p ON p.id=a.project_id \
             JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id \
             JOIN criteria c ON c.id=a.criterion_id AND c.project_id=a.project_id \
             WHERE a.project_id=?1 AND a.task_id=?2 AND a.id>?3 \
             AND (?4 OR a.voided_at IS NULL) ORDER BY a.id LIMIT ?5"
        );
        let rows = object_rows(
            &tx,
            &sql,
            &[
                &project,
                &task_id,
                &after,
                &include_voided,
                &(limit as i64 + 1),
            ],
        )?;
        drop(tx);
        finish_page(rows, limit, binding, "attestations", slug)
    }

    /// Attention rows for one project, optionally filtered by status.
    pub fn list_attention(
        &self,
        slug: &str,
        status: Option<&str>,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        validate_slug(slug)?;
        if status.is_some_and(|s| s.parse::<AttentionStatus>().is_err()) {
            return Err(Error::Validation);
        }
        let limit = page_limit(limit)?;
        let filters = json!({"status": status});
        let binding = Binding {
            project: Some(slug),
            path: ATTENTION,
            filters: &filters,
        };
        let cursor = decode_cursor(token, binding)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let sql = format!(
            "SELECT a.id, {ATN_OBJECT} FROM attention_items a \
             JOIN projects p ON p.id=a.project_id \
             JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id \
             WHERE a.project_id=?1 AND a.id>?2 AND (?3 IS NULL OR a.status=?3) \
             ORDER BY a.id LIMIT ?4"
        );
        let rows = object_rows(&tx, &sql, &[&project, &after, &status, &(limit as i64 + 1)])?;
        drop(tx);
        finish_page(rows, limit, binding, "items", slug)
    }

    /// Attention detail: list fields plus the full task row and every
    /// attestation for that task, including voided receipts.
    pub fn show_attention(&self, slug: &str, attention_key: &str) -> Result<Value, Error> {
        validate_slug(slug)?;
        attention_key
            .parse::<AtnKey>()
            .map_err(|_| Error::Validation)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let (id, task_id): (String, String) = tx
            .query_row(
                "SELECT id,task_id FROM attention_items WHERE project_id=? AND atn_key=?",
                params![project, attention_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let mut detail = attention_object(&tx, &project, &id)?;
        detail["task"] = task_object(&tx, &project, &task_id)?;
        detail["attestations"] = Value::Array(attestations(&tx, &project, &task_id, true)?);
        Ok(detail)
    }

    /// Grants for one project, optionally filtered by task. Rows retain
    /// every hashed field exactly, plus task_key/spec_key/rev/project.
    pub fn list_grants(
        &self,
        slug: &str,
        task_key: Option<&str>,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        validate_slug(slug)?;
        if task_key.is_some_and(|k| k.parse::<TaskKey>().is_err()) {
            return Err(Error::Validation);
        }
        let limit = page_limit(limit)?;
        let filters = json!({"task_key": task_key});
        let binding = Binding {
            project: Some(slug),
            path: GRANTS,
            filters: &filters,
        };
        let cursor = decode_cursor(token, binding)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let sql = format!(
            "SELECT g.id, {GRANT_OBJECT} FROM delivery_grants g \
             JOIN projects p ON p.id=g.project_id \
             JOIN tasks t ON t.id=g.task_id AND t.project_id=g.project_id \
             JOIN spec_revisions v ON v.id=g.spec_rev_id AND v.project_id=g.project_id \
             JOIN specs s ON s.id=v.spec_id AND s.project_id=v.project_id \
             WHERE g.project_id=?1 AND g.id>?2 AND (?3 IS NULL OR t.task_key=?3) \
             ORDER BY g.id LIMIT ?4"
        );
        let rows = object_rows(
            &tx,
            &sql,
            &[&project, &after, &task_key, &(limit as i64 + 1)],
        )?;
        drop(tx);
        finish_page(rows, limit, binding, "grants", slug)
    }

    /// One grant by human key, with hash-chain pointers.
    pub fn show_grant(&self, slug: &str, grant_key: &str) -> Result<Value, Error> {
        validate_slug(slug)?;
        grant_key.parse::<GrtKey>().map_err(|_| Error::Validation)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let id: String = tx
            .query_row(
                "SELECT id FROM delivery_grants WHERE project_id=? AND grant_key=?",
                params![project, grant_key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        grant_object(&tx, &project, &id)
    }

    /// Historical events after `since` (exclusive) and/or after the cursor
    /// position, whichever is further. An unknown or wrong-project `since`
    /// is a Validation error before any row is read. The cursor returned
    /// pages further forward; `since` remains part of its binding.
    pub fn list_events(
        &self,
        slug: &str,
        since: Option<&str>,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        self.search_events(
            slug,
            EventFilter {
                since,
                ..Default::default()
            },
            limit,
            token,
        )
    }

    pub fn search_events(
        &self,
        slug: &str,
        filter: EventFilter<'_>,
        limit: Option<u16>,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        validate_slug(slug)?;
        let EventFilter {
            since,
            order,
            kind,
            event_id,
            q,
        } = filter;
        if [since, event_id]
            .into_iter()
            .flatten()
            .any(|id| id.parse::<ProjectId>().is_err())
            || kind.is_some_and(|k| !crate::events::TYPES.contains(&k))
        {
            return Err(Error::Validation);
        }
        let desc = match order.unwrap_or("asc") {
            "asc" => false,
            "desc" => true,
            _ => return Err(Error::Validation),
        };
        let q = q.map(normalize).transpose()?;
        let limit = page_limit(limit)?;
        let mut filters = json!({"since":since});
        if desc {
            filters["order"] = json!("desc");
        }
        for (key, value) in [("type", kind), ("event_id", event_id), ("q", q.as_deref())] {
            if let Some(value) = value {
                filters[key] = json!(value);
            }
        }
        let binding = Binding {
            project: Some(slug),
            path: EVENTS,
            filters: &filters,
        };
        let cursor = decode_cursor(token, binding)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        if let Some(since) = since {
            let known: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM events WHERE id=? AND project_id=?)",
                params![since, project],
                |r| r.get(0),
            )?;
            if !known {
                return Err(Error::Validation);
            }
        }
        let mut sql = String::from(
            "SELECT e.id,json_object('event_id',e.id,'project',p.slug,
            'type',e.type,'entity_key',e.entity_key,'actor',e.actor,'source',e.source,
            'payload',json(e.payload),'created_at',e.created_at)
            FROM events e JOIN projects p ON p.id=e.project_id ",
        );
        if q.is_some() {
            sql.push_str("LEFT JOIN tasks t ON t.project_id=e.project_id AND t.task_key=e.entity_key
                LEFT JOIN specs s ON s.project_id=e.project_id AND s.spec_key=e.entity_key
                LEFT JOIN refs r ON r.project_id=e.project_id AND r.ref_key=e.entity_key
                LEFT JOIN tasks u ON u.project_id=e.project_id AND u.task_key=json_extract(e.payload,'$.task_key') ");
        }
        sql.push_str("WHERE e.project_id=? AND e.id>? ");
        let lower = since.unwrap_or("");
        let mut args: Vec<&dyn rusqlite::ToSql> = vec![&project, &lower];
        let position = cursor.as_ref().map(Cursor::last_id);
        if position.is_some() {
            sql.push_str(if desc { "AND e.id<? " } else { "AND e.id>? " });
            args.push(&position);
        }
        if kind.is_some() {
            sql.push_str("AND e.type=? ");
            args.push(&kind);
        }
        if event_id.is_some() {
            sql.push_str("AND e.id=? ");
            args.push(&event_id);
        }
        let words: Vec<_> = q.as_deref().unwrap_or("").split_whitespace().collect();
        for word in &words {
            args.push(word);
            // Only the parameter number is interpolated. SQLite lower() is ASCII only.
            let n = args.len();
            sql.push_str(&format!(
                "AND (instr(lower(e.type),?{n}) OR instr(lower(e.actor),?{n})
                OR instr(lower(e.entity_key),?{n}) OR instr(lower(e.source),?{n})
                OR instr(lower(e.created_at),?{n}) OR instr(lower(e.id),?{n})
                OR instr(lower(e.payload),?{n}) OR instr(lower(t.title),?{n})
                OR instr(lower(s.title),?{n}) OR instr(lower(r.title),?{n})
                OR instr(lower(u.title),?{n})) "
            ));
        }
        sql.push_str(if desc {
            "ORDER BY e.id DESC LIMIT ?"
        } else {
            "ORDER BY e.id LIMIT ?"
        });
        let count = limit as i64 + 1;
        args.push(&count);
        let rows = object_rows(&tx, &sql, &args)?;
        finish_page(rows, limit, binding, "events", slug)
    }
}

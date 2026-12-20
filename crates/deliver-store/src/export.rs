//! Deterministic Markdown export (REST §3.8, MCP §5, TASK-016).
//!
//! Layout (byte-for-byte stable: `\n` endings, one trailing newline, no
//! wall-clock timestamps, no ULIDs):
//! `# Deliver export: <slug>`, then per spec (id order) a `##` section with
//! latest revision, requirements (refs, then criteria with
//! kind/threshold/borderline_min/rule), tasks (pinned ACs in gate order,
//! dependencies, bound artifact), receipts (incl. voided) and grants
//! (key, task, mode, 12-char hash prefix, override reasons when present).
//! Empty Tasks/Receipts/Grants sections are omitted.
//! [`Store::render_spec_markdown`] renders one spec (latest revision)
//! with a `#` heading and requirements only, reusing the same renderer.
use crate::{Store, StoreError as Error};
use deliver_core::types::SpecKey;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

struct RefRow {
    ref_key: String,
    title: String,
    version: String,
    uri: Option<String>,
    sha256: String,
}
struct CriterionRow {
    ac_key: String,
    kind: String,
    description: String,
    threshold: Option<f64>,
    borderline_min: Option<f64>,
    rule: Value,
}
struct RequirementRow {
    req_key: String,
    title: String,
    body: String,
    refs: Vec<RefRow>,
    criteria: Vec<CriterionRow>,
}
struct TaskRow {
    task_key: String,
    title: String,
    state: String,
    risk: String,
    pinned: Vec<String>,
    depends_on: Vec<String>,
    artifact: Option<(String, String)>,
}
struct ReceiptRow {
    att_key: String,
    task_key: String,
    ac_key: String,
    status: String,
    score: Option<f64>,
    void_reason: Option<String>,
}
struct GrantRow {
    grant_key: String,
    task_key: String,
    mode: String,
    grant_hash: String,
    override_reasons: Option<Value>,
}
struct SpecRow {
    spec_key: String,
    title: String,
    rev: i64,
    status: String,
    requirements: Vec<RequirementRow>,
    tasks: Vec<TaskRow>,
    receipts: Vec<ReceiptRow>,
    grants: Vec<GrantRow>,
}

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

fn number(value: f64) -> String {
    serde_json::Number::from_f64(value).map_or_else(|| "-".to_owned(), |n| n.to_string())
}

struct TaskIdRow {
    id: String,
    task_key: String,
    title: String,
    state: String,
    risk: String,
    artifact_uri: Option<String>,
    artifact_hash: Option<String>,
}

fn gather_spec(
    db: &Connection,
    project: &str,
    spec_id: &str,
    with_links: bool,
) -> Result<SpecRow, Error> {
    let (spec_key, title, rev_id, rev, status): (String, String, String, i64, String) = db
        .query_row(
            "SELECT s.spec_key,s.title,v.id,v.rev,v.status FROM specs s \
             JOIN spec_revisions v ON v.id=(SELECT id FROM spec_revisions WHERE spec_id=s.id \
             AND project_id=s.project_id ORDER BY rev DESC LIMIT 1) \
             WHERE s.project_id=? AND s.id=?",
            params![project, spec_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;
    let mut requirements = Vec::new();
    {
        let mut stmt = db.prepare(
            "SELECT r.id,r.req_key,r.title,r.body FROM requirements r \
             WHERE r.spec_rev_id=? AND r.project_id=? ORDER BY r.id",
        )?;
        let mut rows = stmt.query(params![rev_id, project])?;
        let mut reqs = Vec::new();
        while let Some(row) = rows.next()? {
            reqs.push((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ));
        }
        drop(rows);
        drop(stmt);
        for (req_id, req_key, title, body) in reqs {
            let mut refs = Vec::new();
            {
                let mut stmt = db.prepare(
                    "SELECT f.ref_key,f.title,f.version,f.uri,f.sha256 \
                     FROM requirement_refs l JOIN refs f ON f.id=l.ref_id \
                     WHERE l.requirement_id=? ORDER BY f.id",
                )?;
                let mut rows = stmt.query([&req_id])?;
                while let Some(row) = rows.next()? {
                    refs.push(RefRow {
                        ref_key: row.get(0)?,
                        title: row.get(1)?,
                        version: row.get(2)?,
                        uri: row.get(3)?,
                        sha256: row.get(4)?,
                    });
                }
            }
            let mut criteria = Vec::new();
            {
                let mut stmt = db.prepare(
                    "SELECT ac_key,kind,description,threshold,borderline_min,rule_json \
                     FROM criteria WHERE requirement_id=? ORDER BY id",
                )?;
                let mut rows = stmt.query([&req_id])?;
                while let Some(row) = rows.next()? {
                    criteria.push(CriterionRow {
                        ac_key: row.get(0)?,
                        kind: row.get(1)?,
                        description: row.get(2)?,
                        threshold: row.get(3)?,
                        borderline_min: row.get(4)?,
                        rule: serde_json::from_str(&row.get::<_, String>(5)?)
                            .map_err(|_| Error::InvalidData)?,
                    });
                }
            }
            requirements.push(RequirementRow {
                req_key,
                title,
                body,
                refs,
                criteria,
            });
        }
    }
    let (mut tasks, mut receipts, mut grants) = (Vec::new(), Vec::new(), Vec::new());
    if with_links {
        let task_ids: Vec<TaskIdRow> = {
            let mut stmt = db.prepare(
                "SELECT t.id,t.task_key,t.title,t.state,t.risk,t.artifact_uri,t.artifact_hash \
                 FROM tasks t WHERE t.project_id=? AND t.spec_id=? ORDER BY t.id",
            )?;
            let mut rows = stmt.query(params![project, spec_id])?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                out.push(TaskIdRow {
                    id: row.get(0)?,
                    task_key: row.get(1)?,
                    title: row.get(2)?,
                    state: row.get(3)?,
                    risk: row.get(4)?,
                    artifact_uri: row.get(5)?,
                    artifact_hash: row.get(6)?,
                });
            }
            out
        };
        for task in task_ids {
            let TaskIdRow {
                id: task_id,
                task_key,
                title,
                state,
                risk,
                artifact_uri: uri,
                artifact_hash: hash,
            } = task;
            let pinned: Vec<String> = {
                let mut stmt = db.prepare(
                    "SELECT c.ac_key FROM task_criteria tc JOIN criteria c ON c.id=tc.criterion_id \
                     WHERE tc.task_id=? ORDER BY CASE c.kind WHEN 'SPEC' THEN 0 \
                     WHEN 'DETERMINISTIC' THEN 1 WHEN 'EVAL' THEN 2 ELSE 3 END, c.ac_key",
                )?;
                let mut rows = stmt.query([&task_id])?;
                let mut out = Vec::new();
                while let Some(row) = rows.next()? {
                    out.push(row.get::<_, String>(0)?);
                }
                out
            };
            let depends_on: Vec<String> = db
                .prepare(
                    "SELECT t.task_key FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_id \
                     WHERE d.task_id=? ORDER BY t.id",
                )?
                .query_map([&task_id], |r| r.get::<_, String>(0))?
                .collect::<Result<_, _>>()?;
            tasks.push(TaskRow {
                task_key,
                title,
                state,
                risk,
                pinned,
                depends_on,
                artifact: match (uri, hash) {
                    (Some(u), Some(h)) => Some((u, h)),
                    _ => None,
                },
            });
        }
        {
            let mut stmt = db.prepare(
                "SELECT a.att_key,t.task_key,c.ac_key,a.status,a.score,a.void_reason \
                 FROM attestations a JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id \
                 JOIN criteria c ON c.id=a.criterion_id AND c.project_id=a.project_id \
                 WHERE a.project_id=? AND t.spec_id=? ORDER BY a.id",
            )?;
            let mut rows = stmt.query(params![project, spec_id])?;
            while let Some(row) = rows.next()? {
                receipts.push(ReceiptRow {
                    att_key: row.get(0)?,
                    task_key: row.get(1)?,
                    ac_key: row.get(2)?,
                    status: row.get(3)?,
                    score: row.get(4)?,
                    void_reason: row.get(5)?,
                });
            }
        }
        {
            let mut stmt = db.prepare(
                "SELECT g.grant_key,t.task_key,g.mode,g.grant_hash,g.override_reasons_json \
                 FROM delivery_grants g JOIN tasks t ON t.id=g.task_id AND t.project_id=g.project_id \
                 WHERE g.project_id=? AND t.spec_id=? ORDER BY length(g.grant_key),g.grant_key",
            )?;
            let mut rows = stmt.query(params![project, spec_id])?;
            while let Some(row) = rows.next()? {
                let raw: Option<String> = row.get(4)?;
                grants.push(GrantRow {
                    grant_key: row.get(0)?,
                    task_key: row.get(1)?,
                    mode: row.get(2)?,
                    grant_hash: row.get(3)?,
                    override_reasons: match raw {
                        Some(text) => {
                            Some(serde_json::from_str(&text).map_err(|_| Error::InvalidData)?)
                        }
                        None => None,
                    },
                });
            }
        }
    }
    Ok(SpecRow {
        spec_key,
        title,
        rev,
        status,
        requirements,
        tasks,
        receipts,
        grants,
    })
}

fn render_requirements(out: &mut String, spec: &SpecRow) {
    if spec.requirements.is_empty() {
        return;
    }
    out.push_str("\n### Requirements\n");
    for req in &spec.requirements {
        out.push_str(&format!(
            "\n#### {}: {}\n\n{}\n",
            req.req_key, req.title, req.body
        ));
        if !req.refs.is_empty() {
            out.push_str("\n- Refs:\n");
            for reference in &req.refs {
                let uri = reference
                    .uri
                    .as_ref()
                    .map_or_else(String::new, |u| format!(" {u}"));
                out.push_str(&format!(
                    "  - {} \"{}\" {}{} sha256:{}\n",
                    reference.ref_key, reference.title, reference.version, uri, reference.sha256
                ));
            }
        }
        if !req.criteria.is_empty() {
            // No blank line after a Refs block; blank separates body-only reqs.
            out.push_str(if req.refs.is_empty() {
                "\n- Criteria:\n"
            } else {
                "- Criteria:\n"
            });
            for criterion in &req.criteria {
                let mut extras: Vec<String> = Vec::new();
                if let Some(threshold) = criterion.threshold {
                    extras.push(format!("threshold: {}", number(threshold)));
                }
                if let Some(borderline) = criterion.borderline_min {
                    extras.push(format!("borderline_min: {}", number(borderline)));
                }
                if !criterion.rule.as_object().is_some_and(|o| o.is_empty()) {
                    extras.push(format!(
                        "rule: {}",
                        serde_json::to_string(&criterion.rule)
                            .map_err(|_| Error::InvalidData)
                            .unwrap_or_default()
                    ));
                }
                let suffix = if extras.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", extras.join(", "))
                };
                out.push_str(&format!(
                    "  - {} [{}] {}{}\n",
                    criterion.ac_key, criterion.kind, criterion.description, suffix
                ));
            }
        }
    }
}

fn render_spec(out: &mut String, spec: &SpecRow, heading: &str, with_links: bool) {
    out.push_str(&format!(
        "{heading} {}: {}\n\n- Revision: {}\n- Status: {}\n",
        spec.spec_key, spec.title, spec.rev, spec.status
    ));
    render_requirements(out, spec);
    if !with_links {
        return;
    }
    if !spec.tasks.is_empty() {
        out.push_str("\n### Tasks\n\n");
        for task in &spec.tasks {
            out.push_str(&format!(
                "- {}: {} [{}] risk={}\n",
                task.task_key, task.title, task.state, task.risk
            ));
            out.push_str(&format!("  - Pinned: {}\n", task.pinned.join(", ")));
            if !task.depends_on.is_empty() {
                out.push_str(&format!("  - Depends on: {}\n", task.depends_on.join(", ")));
            }
            if let Some((uri, hash)) = &task.artifact {
                out.push_str(&format!("  - Artifact: {uri} {hash}\n"));
            }
        }
    }
    if !spec.receipts.is_empty() {
        out.push_str("\n### Receipts\n\n");
        for receipt in &spec.receipts {
            let score = receipt.score.map_or_else(|| "-".to_owned(), number);
            out.push_str(&format!(
                "- {} {} {} {} score: {}",
                receipt.att_key, receipt.task_key, receipt.ac_key, receipt.status, score
            ));
            if let Some(reason) = &receipt.void_reason {
                out.push_str(&format!(" voided: {reason}"));
            }
            out.push('\n');
        }
    }
    if !spec.grants.is_empty() {
        out.push_str("\n### Grants\n\n");
        for grant in &spec.grants {
            let prefix: String = grant.grant_hash.chars().take(12).collect();
            out.push_str(&format!(
                "- {} {} {} grant_hash: {}",
                grant.grant_key, grant.task_key, grant.mode, prefix
            ));
            if let Some(reasons) = &grant.override_reasons {
                match serde_json::to_string(reasons) {
                    Ok(text) => out.push_str(&format!(" override_reasons: {text}")),
                    Err(_) => out.push_str(" override_reasons: ?"),
                }
            }
            out.push('\n');
        }
    }
}

impl Store {
    /// Deterministic Markdown of a project's specs/tasks/receipts/grants,
    /// optionally scoped to one spec. Unknown project or spec -> NotFound.
    pub fn export_markdown(&self, slug: &str, spec_key: Option<&str>) -> Result<String, Error> {
        validate_slug(slug)?;
        if let Some(spec) = spec_key {
            spec.parse::<SpecKey>().map_err(|_| Error::Validation)?;
        }
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project: String = tx
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?
            .ok_or(Error::NotFound)?;
        let spec_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM specs WHERE project_id=? AND (?2 IS NULL OR spec_key=?2) ORDER BY id",
            )?;
            let mut rows = stmt.query(params![project, spec_key])?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                out.push(row.get::<_, String>(0)?);
            }
            out
        };
        if spec_key.is_some() && spec_ids.is_empty() {
            return Err(Error::NotFound);
        }
        let mut specs = Vec::new();
        for id in &spec_ids {
            specs.push(gather_spec(&tx, &project, id, true)?);
        }
        drop(tx);
        let mut out = format!("# Deliver export: {slug}\n");
        for spec in &specs {
            out.push('\n');
            render_spec(&mut out, spec, "##", true);
        }
        Ok(out)
    }

    /// Latest revision of one spec as Markdown (MCP spec resource).
    pub fn render_spec_markdown(&self, slug: &str, spec_key: &str) -> Result<String, Error> {
        validate_slug(slug)?;
        spec_key.parse::<SpecKey>().map_err(|_| Error::Validation)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project: String = tx
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?
            .ok_or(Error::NotFound)?;
        let id: String = tx
            .query_row(
                "SELECT id FROM specs WHERE project_id=? AND spec_key=?",
                params![project, spec_key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let spec = gather_spec(&tx, &project, &id, false)?;
        drop(tx);
        let mut out = String::new();
        render_spec(&mut out, &spec, "#", false);
        Ok(out)
    }
}

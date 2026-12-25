//! Deterministic report (REST §6.7) and separate MCP §5 spec resource.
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
struct SpecRow {
    spec_key: String,
    title: String,
    rev: i64,
    status: String,
    requirements: Vec<RequirementRow>,
    content: String,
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

fn gather_spec(db: &Connection, project: &str, spec_id: &str) -> Result<SpecRow, Error> {
    let (spec_key, title, rev_id, rev, status, content): (
        String,
        String,
        String,
        i64,
        String,
        String,
    ) = db.query_row(
        "SELECT s.spec_key,s.title,v.id,v.rev,v.status,v.content FROM specs s \
             JOIN spec_revisions v ON v.id=(SELECT id FROM spec_revisions WHERE spec_id=s.id \
             AND project_id=s.project_id ORDER BY rev DESC LIMIT 1) \
             WHERE s.project_id=? AND s.id=?",
        params![project, spec_id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        },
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

    Ok(SpecRow {
        spec_key,
        title,
        rev,
        status,
        content,
        requirements,
    })
}

// Original MCP resource formatting, independent of the human report.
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

fn words(code: &str) -> &str {
    match code {
        "DRAFT" => "Draft",
        "APPROVED" => "Approved",
        "SPEC" => "Follows the rules",
        "DETERMINISTIC" => "Automatic test",
        "EVAL" => "Quality score",
        "HUMAN" => "Sign-off by a person",
        "READY" => "Ready to start",
        "DISPATCHED" => "Started",
        "IN_PROGRESS" => "In progress",
        "SUBMITTED" => "Handed in",
        "EVALUATING" => "Being checked",
        "NEEDS_ATTENTION" => "Needs review",
        "DELIVERED" => "Completed",
        "REJECTED" => "Rejected",
        "CANCELED" => "Stopped",
        "low" => "Low",
        "medium" => "Medium",
        "high" => "High",
        "PASS" => "Passed",
        "FAIL" => "Failed",
        "BORDERLINE" => "Borderline",
        "ARTIFACT_HASH_CHANGED" => "No longer counts: the file changed",
        "SUPERSEDED" => "No longer counts: the check ran again",
        "REPIN_SPEC" => "No longer counts: the spec was updated",
        "AUTO" => "Approved automatically",
        "HUMAN_APPROVED" => "Approved by you",
        "HUMAN_OVERRIDE" => "Approved anyway",
        "TRIES_USED" => "The tries for a step are used up",
        "SPEC_DRIFT" => "Spec changed",
        "GATE_FAILED" => "Check failed",
        "FLAG_NOT_ALLOWED" => "Flag needs approval",
        "LOW_RISK_REQUIRED" => "High risk",
        "EVAL_BORDERLINE" => "Borderline score",
        "HUMAN_CRITERION" => "Needs sign-off",
        "AMBIGUITY_FLAGGED" => "Question for you",
        "MISSING_EVIDENCE" => "Check not done",
        "STALE_EVIDENCE" => "Check out of date",
        _ => code,
    }
}

fn report_spec(out: &mut String, spec: &SpecRow) {
    let status = if spec.status == "SUPERSEDED" {
        "Replaced"
    } else {
        words(&spec.status)
    };
    out.push_str(&format!(
        "\n## Spec: {}, version {}\n\nSpec number {}. {}.\n",
        spec.title, spec.rev, spec.spec_key, status
    ));
    if !spec.content.trim().is_empty() {
        out.push_str(&format!("\n{}\n", spec.content));
    }
    if !spec.requirements.is_empty() {
        out.push('\n');
    }
    for req in &spec.requirements {
        out.push_str(&format!(
            "- {} (requirement number {})\n",
            req.title, req.req_key
        ));
        if !req.body.trim().is_empty() {
            out.push_str(&format!("  {}\n", req.body.replace('\n', "\n  ")));
        }
        for f in &req.refs {
            out.push_str(&format!(
                "  - Reference: {}, version {} (reference number {})\n",
                f.title, f.version, f.ref_key
            ));
            if let Some(uri) = &f.uri {
                out.push_str(&format!("    Address: {uri}\n"));
            }
            out.push_str(&format!("    Fingerprint: {}\n", f.sha256));
        }
        for c in &req.criteria {
            out.push_str(&format!(
                "  - {}: {} (check number {})\n",
                words(&c.kind),
                c.description,
                c.ac_key
            ));
            if let Some(threshold) = c.threshold {
                out.push_str(&format!("    Needs a score above {}.\n", number(threshold)));
                if let Some(min) = c.borderline_min {
                    out.push_str(&format!(
                        "    Borderline from {} to {}.\n",
                        number(min),
                        number(threshold)
                    ));
                }
            }
            if !c.rule.as_object().is_some_and(|v| v.is_empty()) {
                out.push_str(&format!("    Rule: {}\n", c.rule));
            }
        }
    }
}

// Order across specs, not within each spec. Join each result to its original
// criterion, including results for checks no longer pinned after a repin.
fn report_tasks(
    db: &Connection,
    out: &mut String,
    project: &str,
    scope: Option<&str>,
) -> Result<(), Error> {
    out.push_str("\n## Tasks and their check results\n\n");
    let mut tasks=db.prepare(
        "SELECT t.id,t.title,t.state,t.task_key,s.title,v.rev,t.risk,t.artifact_uri,t.artifact_hash,
            (SELECT group_concat(c.ac_key, ', ' ORDER BY CASE c.kind WHEN 'SPEC' THEN 0
                WHEN 'DETERMINISTIC' THEN 1 WHEN 'EVAL' THEN 2 ELSE 3 END,c.ac_key)
             FROM task_criteria tc JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
             WHERE tc.task_id=t.id),
            (SELECT group_concat(d.title || ' (task number ' || d.task_key || ')', ', ' ORDER BY d.id)
             FROM task_dependencies dep JOIN tasks d ON d.id=dep.depends_on_id AND d.project_id=t.project_id
             WHERE dep.task_id=t.id)
         FROM tasks t JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id
         JOIN spec_revisions v ON v.id=t.spec_rev_id AND v.project_id=t.project_id AND v.spec_id=s.id
         WHERE t.project_id=?1 AND (?2 IS NULL OR s.spec_key=?2) ORDER BY t.id")?;
    let mut results = db.prepare(
        "SELECT c.description,a.status,a.score,a.void_reason,a.att_key
         FROM attestations a JOIN criteria c ON c.id=a.criterion_id AND c.project_id=a.project_id
         WHERE a.project_id=? AND a.task_id=? ORDER BY a.id",
    )?;
    let mut rows = tasks.query(params![project, scope])?;
    let mut empty = true;
    while let Some(row) = rows.next()? {
        empty = false;
        let text = |i: usize| row.get::<_, String>(i);
        out.push_str(&format!("- {}: {} (task number {})\n  Follows “{}”, version {}.\n  Risk: {}\n  Checks it has to pass: {}\n",
            text(1)?,words(&text(2)?),text(3)?,text(4)?,row.get::<_,i64>(5)?,words(&text(6)?),row.get::<_,Option<String>>(9)?.unwrap_or_default()));
        if let Some(deps) = row.get::<_, Option<String>>(10)? {
            out.push_str(&format!("  Starts after: {deps}\n"));
        }
        if let Some(uri) = row.get::<_, Option<String>>(7)? {
            out.push_str(&format!(
                "  Address of the file: {uri}\n  Fingerprint of the file: {}\n",
                text(8)?
            ));
        }
        let mut checks = results.query(params![project, text(0)?])?;
        while let Some(check) = checks.next()? {
            out.push_str(&format!(
                "  - {}: {}",
                check.get::<_, String>(0)?,
                words(&check.get::<_, String>(1)?)
            ));
            if let Some(score) = check.get::<_, Option<f64>>(2)? {
                out.push_str(&format!(", score {} of 1", number(score)));
            }
            if let Some(reason) = check.get::<_, Option<String>>(3)? {
                out.push_str(&format!(". {}", words(&reason)));
            }
            out.push_str(&format!(
                " (result number {})\n",
                check.get::<_, String>(4)?
            ));
        }
    }
    if empty {
        out.push_str("None\n");
    }
    Ok(())
}

fn report_grants(
    db: &Connection,
    out: &mut String,
    project: &str,
    scope: Option<&str>,
) -> Result<(), Error> {
    out.push_str("\n## Receipts\n\n");
    let mut stmt = db.prepare(
        "SELECT t.title,g.mode,g.grant_key,g.issued_at,g.override_reasons_json,g.grant_hash
         FROM delivery_grants g JOIN tasks t ON t.id=g.task_id AND t.project_id=g.project_id
         JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id
         WHERE g.project_id=?1 AND (?2 IS NULL OR s.spec_key=?2)
         ORDER BY length(g.grant_key),g.grant_key",
    )?;
    let mut rows = stmt.query(params![project, scope])?;
    let mut empty = true;
    while let Some(row) = rows.next()? {
        empty = false;
        let text = |i: usize| row.get::<_, String>(i);
        out.push_str(&format!(
            "- {}: {} (receipt number {})\n  Issued: {}\n",
            text(0)?,
            words(&text(1)?),
            text(2)?,
            text(3)?
        ));
        if let Some(raw) = row.get::<_, Option<String>>(4)? {
            let reasons: Vec<Value> = serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?;
            for reason in reasons {
                let code = reason["code"].as_str().ok_or(Error::InvalidData)?;
                let detail = reason["detail"].as_str().ok_or(Error::InvalidData)?;
                out.push_str(&format!(
                    "  Point that was open: {}. {detail}\n",
                    words(code)
                ));
            }
        }
        out.push_str(&format!("  Code of this receipt: {}\n", text(5)?));
    }
    if empty {
        out.push_str("None\n");
    }
    Ok(())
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
        let (project, name): (String, String) = tx
            .query_row("SELECT id,name FROM projects WHERE slug=?", [slug], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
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

        let mut out = format!("# Report: {name}\n");
        for id in spec_ids {
            report_spec(&mut out, &gather_spec(&tx, &project, &id)?);
        }
        report_tasks(&tx, &mut out, &project, spec_key)?;
        report_grants(&tx, &mut out, &project, spec_key)?;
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
        let spec = gather_spec(&tx, &project, &id)?;
        drop(tx);
        let mut out = String::new();
        out.push_str(&format!(
            "# {}: {}\n\n- Revision: {}\n- Status: {}\n",
            spec.spec_key, spec.title, spec.rev, spec.status
        ));
        render_requirements(&mut out, &spec);
        Ok(out)
    }
}

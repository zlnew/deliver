//! Draft editing (REQ-DLV-003/004). Reads use a single snapshot. All lookups
//! for writes, including status and ownership checks, run under BEGIN IMMEDIATE.
use crate::{Audit, Request, Response, Store, StoreError as Error, Write, write::IdTable};
use novalit_core::{
    canonical::canonical_digest,
    types::{AcKey, CriterionKind, ReqKey, SpecKey},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashSet;

fn validate(slug: &str, spec: Option<&str>, rev: Option<i64>) -> Result<(), Error> {
    if slug.len() > 63
        || !slug.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        || !slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        || spec.is_some_and(|s| s.parse::<SpecKey>().is_err())
        || rev.is_some_and(|n| n < 1)
    {
        return Err(Error::Validation);
    }
    Ok(())
}

fn digest(value: Value) -> Result<String, Error> {
    canonical_digest(&value)
        .map(|h| h.to_string())
        .map_err(|_| Error::InvalidData)
}

fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str, Error> {
    v[name].as_str().ok_or(Error::InvalidData)
}

struct Revision {
    spec_id: String,
    id: String,
    number: i64,
    detail: Value,
}

pub(crate) const REVISIONS: &str = "(SELECT json_group_array(json_object(
    'rev',h.rev,'status',h.status,'proposal',json((SELECT proposal FROM revision_proposals WHERE id=h.id)),'approved_at',h.approved_at) ORDER BY h.rev)
    FROM spec_revisions h WHERE h.project_id=s.project_id AND h.spec_id=s.id)";

fn revision(
    db: &Connection,
    project: &str,
    spec: &str,
    rev: Option<i64>,
) -> Result<Revision, Error> {
    let (spec_id, id, number, raw): (String, String, i64, String) = db
        .query_row(
            &format!("SELECT s.id,v.id,v.rev,json_object('revisions',{REVISIONS},'proposal',json((SELECT proposal FROM revision_proposals WHERE id=v.id)),'project',p.slug,'spec_key',s.spec_key,'title',s.title,
          'id',v.id,'rev',v.rev,'status',v.status,'content',v.content,'content_hash',v.content_hash,
          'approval_note',v.approval_note,'approved_by',v.approved_by,'approved_at',v.approved_at,
          'created_by',v.created_by,'created_at',v.created_at)
         FROM specs s JOIN projects p ON p.id=s.project_id
         JOIN spec_revisions v ON v.spec_id=s.id AND v.project_id=s.project_id
         WHERE s.project_id=?1 AND s.spec_key=?2 AND (?3 IS NULL OR v.rev=?3)
         ORDER BY v.rev DESC LIMIT 1"),
            params![project, spec, rev],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    Ok(Revision {
        spec_id,
        id,
        number,
        detail: serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?,
    })
}

// Don't filter malformed joins away: a partial tree could otherwise be copied,
// hashed, or deleted as if the foreign children did not exist.
fn check_tree(db: &Connection, project: &str, rev: &str) -> Result<(), Error> {
    let bad: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM requirements r WHERE r.spec_rev_id=?1 AND
         (r.project_id<>?2 OR EXISTS(SELECT 1 FROM criteria c WHERE c.requirement_id=r.id AND c.project_id<>?2)
          OR EXISTS(SELECT 1 FROM requirement_refs l JOIN refs f ON f.id=l.ref_id
                    WHERE l.requirement_id=r.id AND f.project_id<>?2)))",
        params![rev, project],
        |r| r.get(0),
    )?;
    if bad {
        return Err(Error::InvalidData);
    }
    Ok(())
}

fn objects(db: &Connection, sql: &str, id: &str) -> Result<Vec<Value>, Error> {
    db.prepare_cached(sql)?
        .query_map([id], |r| r.get::<_, String>(0))?
        .map(|raw| serde_json::from_str(&raw?).map_err(|_| Error::InvalidData))
        .collect()
}

fn criteria(db: &Connection, id: &str) -> Result<Vec<Value>, Error> {
    // Read REALs directly, avoiding SQLite JSON's decimal formatting in JCS inputs.
    let mut stmt = db.prepare_cached(
        "SELECT json_object('project',p.slug,'id',c.id,'req_key',r.req_key,'lineage_id',c.lineage_id,
         'ac_key',c.ac_key,'kind',c.kind,'public_kind',c.public_kind,'description',c.description,'created_at',c.created_at),
         c.threshold,c.borderline_min,c.rule_json FROM current_criteria c JOIN requirements r ON r.id=c.requirement_id
         JOIN projects p ON p.id=c.project_id WHERE c.requirement_id=? ORDER BY c.id",
    )?;
    let mut rows = stmt.query([id])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item: Value =
            serde_json::from_str(&row.get::<_, String>(0)?).map_err(|_| Error::InvalidData)?;
        item["threshold"] = json!(row.get::<_, Option<f64>>(1)?);
        item["borderline_min"] = json!(row.get::<_, Option<f64>>(2)?);
        item["rule_json"] =
            serde_json::from_str(&row.get::<_, String>(3)?).map_err(|_| Error::InvalidData)?;
        items.push(item);
    }
    Ok(items)
}

fn requirements(db: &Connection, project: &str, rev: &str) -> Result<Vec<Value>, Error> {
    check_tree(db, project, rev)?;
    let mut reqs = objects(
        db,
        "SELECT json_object('project',p.slug,'id',r.id,'spec_key',s.spec_key,
        'rev',v.rev,'req_key',r.req_key,'lineage_id',r.lineage_id,'title',r.title,'body',r.body,
        'content_hash',r.content_hash,'created_at',r.created_at)
        FROM requirements r JOIN spec_revisions v ON v.id=r.spec_rev_id JOIN specs s ON s.id=v.spec_id
        JOIN projects p ON p.id=r.project_id WHERE r.spec_rev_id=? ORDER BY r.id",
        rev,
    )?;
    for req in &mut reqs {
        req["criteria"] = Value::Array(criteria(db, field(req, "id")?)?);
    }
    Ok(reqs)
}

impl Write<'_> {
    fn draft(&self, spec: &str, rev: i64) -> Result<Revision, Error> {
        let v = revision(self.db, &self.project_id, spec, Some(rev))?;
        if v.detail["status"] != "DRAFT" || v.detail["proposal"]["state"] == "REJECTED" {
            return Err(Error::InvalidTransition);
        }
        check_tree(self.db, &self.project_id, &v.id)?;
        Ok(v)
    }

    pub(crate) fn decision_target(
        &self,
        spec: &str,
        rev: i64,
        proposed: bool,
    ) -> Result<String, Error> {
        let v = self.draft(spec, rev)?;
        if (v.detail["proposal"]["state"] == "PROPOSED") != proposed {
            return Err(Error::InvalidTransition);
        }
        if !proposed {
            self.validate_proposal(&v.id, field(&v.detail, "content")?)?;
        }
        Ok(v.id)
    }

    fn requirement(&self, rev: &str, key: &str) -> Result<String, Error> {
        self.db
            .query_row(
                "SELECT id FROM requirements WHERE project_id=? AND spec_rev_id=? AND req_key=?",
                params![self.project_id, rev, key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)
    }

    // Schema §6.6: only lineage, never display keys or copy ids, identifies
    // a criterion in the digest. Refs are already in ascending ULID order.
    fn hash_requirement(&self, id: &str) -> Result<(), Error> {
        let (title, body): (String, String) = self.db.query_row(
            "SELECT title,body FROM requirements WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let ids = self
            .db
            .prepare_cached(
                "SELECT ref_id FROM requirement_refs WHERE requirement_id=? ORDER BY ref_id",
            )?
            .query_map([id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut acs = criteria(self.db, id)?;
        acs.sort_by(|a, b| a["lineage_id"].as_str().cmp(&b["lineage_id"].as_str()));
        let rules: Vec<_> = acs
            .iter()
            .map(|c| {
                json!([
                    c["lineage_id"],
                    c["kind"],
                    c["description"],
                    c["threshold"],
                    c["borderline_min"],
                    c["rule_json"]
                ])
            })
            .collect();
        let hash = digest(json!([title, body, ids, rules]))?;
        self.db.execute(
            "UPDATE requirements SET content_hash=? WHERE id=?",
            params![hash, id],
        )?;
        Ok(())
    }

    fn finish_spec(
        &self,
        id: &str,
        spec: &str,
        kind: &str,
        payload: Value,
    ) -> Result<Value, Error> {
        let content: String =
            self.db
                .query_row("SELECT content FROM spec_revisions WHERE id=?", [id], |r| {
                    r.get(0)
                })?;
        let pairs = objects(
            self.db,
            "SELECT json_array(lineage_id,content_hash) FROM requirements
            WHERE spec_rev_id=? ORDER BY lineage_id",
            id,
        )?;
        let hash = digest(json!([content, pairs]))?;
        self.db.execute(
            "INSERT INTO spec_decisions(spec_rev_id,state,actor,at)
             SELECT v.id,'WRITING',?,? FROM spec_revisions v JOIN revision_proposals p ON p.id=v.id
             WHERE v.id=? AND v.content_hash<>? AND p.proposal->>'state'='PROPOSED'",
            params![self.audit.actor, self.now, id, hash],
        )?;
        self.db.execute(
            "UPDATE spec_revisions SET content_hash=? WHERE id=?",
            params![hash, id],
        )?;
        self.event(kind, spec, &payload)?;
        Ok(payload)
    }

    fn insert_req(
        &self,
        rev: &str,
        lineage: Option<&str>,
        title: &str,
        body: &str,
    ) -> Result<(String, String), Error> {
        let id = self.next_id(IdTable::Requirements)?;
        let key = self.allocate("REQ")?;
        self.db.execute(
            "INSERT INTO requirements(id,project_id,spec_rev_id,lineage_id,req_key,title,body,content_hash,created_at)
            VALUES(?,?,?,?,?,?,?,?,?)",
            params![
                id,
                self.project_id,
                rev,
                lineage.unwrap_or(&id),
                key,
                title,
                body,
                digest(json!([title, body, [], []]))?,
                self.now
            ],
        )?;
        Ok((id, key))
    }

    fn insert_ac(&self, req: &str, lineage: Option<&str>, ac: &Value) -> Result<String, Error> {
        let id = self.next_id(IdTable::Criteria)?;
        let key = self.allocate("AC")?;
        self.db.execute(
            "INSERT INTO criteria(id,project_id,requirement_id,lineage_id,ac_key,kind,description,
            threshold,borderline_min,rule_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            params![
                id,
                self.project_id,
                req,
                lineage.unwrap_or(&id),
                key,
                field(ac, "kind")?,
                field(ac, "description")?,
                ac["threshold"].as_f64(),
                ac["borderline_min"].as_f64(),
                ac["rule_json"].to_string(),
                self.now
            ],
        )?;
        Ok(key)
    }

    fn new_revision(
        &self,
        spec_id: &str,
        key: &str,
        rev: i64,
        content: &str,
        source: &[Value],
    ) -> Result<Value, Error> {
        let id = self.next_id(IdTable::SpecRevisions)?;
        self.db.execute(
            "INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at)
          VALUES(?,?,?,?,'DRAFT',?,?,?,?)",
            params![
                id,
                self.project_id,
                spec_id,
                rev,
                content,
                digest(json!([content, []]))?,
                self.audit.actor,
                self.now
            ],
        )?;
        for old in source {
            let (req, _) = self.insert_req(
                &id,
                Some(field(old, "lineage_id")?),
                field(old, "title")?,
                field(old, "body")?,
            )?;
            self.db.execute(
                "INSERT INTO requirement_refs(requirement_id,ref_id)
                SELECT ?,ref_id FROM requirement_refs WHERE requirement_id=?",
                params![req, field(old, "id")?],
            )?;
            for ac in old["criteria"].as_array().ok_or(Error::InvalidData)? {
                self.insert_ac(&req, Some(field(ac, "lineage_id")?), ac)?;
            }
            self.hash_requirement(&req)?;
        }
        self.finish_spec(
            &id,
            key,
            "spec.drafted",
            json!({"spec_key":key,"rev":rev,"status":"DRAFT"}),
        )
    }
}

impl Store {
    pub fn show_spec(&self, slug: &str, spec: &str, rev: Option<i64>) -> Result<Value, Error> {
        validate(slug, Some(spec), rev)?;
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project: String = tx
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?
            .ok_or(Error::NotFound)?;
        let mut v = revision(&tx, &project, spec, rev)?;
        v.detail["reqs"] = Value::Array(requirements(&tx, &project, &v.id)?);
        for req in v.detail["reqs"].as_array_mut().ok_or(Error::InvalidData)? {
            for ac in req["criteria"].as_array_mut().ok_or(Error::InvalidData)? {
                ac["kind"] = ac
                    .as_object_mut()
                    .ok_or(Error::InvalidData)?
                    .remove("public_kind")
                    .ok_or(Error::InvalidData)?;
                for k in ["threshold", "borderline_min", "rule_json"] {
                    ac.as_object_mut().ok_or(Error::InvalidData)?.remove(k);
                }
            }
        }
        crate::proof::annotate(&tx, &project, &mut [&mut v.detail])?;
        Ok(v.detail)
    }

    pub fn create_spec(
        &self,
        audit: Audit<'_>,
        slug: &str,
        title: &str,
        content: &str,
    ) -> Result<Response, Error> {
        validate(slug, None, None)?;
        if title.trim().is_empty() || content.trim().is_empty() {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/specs",
                path: json!({"slug":slug}),
                body: json!({"title":title,"content":content}),
            },
            |w| {
                let id = w.next_id(IdTable::Specs)?;
                let key = w.allocate("SPEC")?;
                w.db.execute(
                    "INSERT INTO specs(id,project_id,spec_key,title,created_at) VALUES(?,?,?,?,?)",
                    params![id, w.project_id, key, title, w.now],
                )?;
                w.new_revision(&id, &key, 1, content, &[])
            },
        )
    }

    pub fn draft_spec(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        content: &str,
    ) -> Result<Response, Error> {
        validate(slug, Some(spec), None)?;
        if content.trim().is_empty() {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/specs/{spec_key}/revisions",
                path: json!({"slug":slug,"spec_key":spec}),
                body: json!({"content":content}),
            },
            |w| {
                let old = revision(w.db, &w.project_id, spec, None)?;
                if old.detail["status"] == "DRAFT" {
                    w.db.execute("UPDATE spec_revisions SET status='SUPERSEDED' WHERE id=? AND status='DRAFT'",[&old.id])?;
                }
                let next = old.number.checked_add(1).ok_or(Error::InvalidData)?;
                let source = requirements(w.db, &w.project_id, &old.id)?;
                w.new_revision(&old.spec_id, spec, next, content, &source)
            },
        )
    }

    /// Old links to references stay as they are.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_requirement(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        rev: i64,
        key: Option<&str>,
        title: &str,
        body: &str,
    ) -> Result<Response, Error> {
        validate(slug, Some(spec), Some(rev))?;
        if title.trim().is_empty()
            || body.trim().is_empty()
            || key.is_some_and(|k| k.parse::<ReqKey>().is_err())
        {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/reqs",
                path: json!({"slug":slug,"spec_key":spec,"rev":rev}),
                body: json!({"req_key":key,"title":title,"body":body}),
            },
            |w| {
                let v = w.draft(spec, rev)?;
                let (id, key) = if let Some(key) = key {
                    let id = w.requirement(&v.id, key)?;
                    w.db.execute(
                        "UPDATE requirements SET title=?,body=? WHERE id=?",
                        params![title, body, id],
                    )?;
                    (id, key.to_owned())
                } else {
                    w.insert_req(&v.id, None, title, body)?
                };
                w.hash_requirement(&id)?;
                w.finish_spec(
                    &v.id,
                    spec,
                    "spec.updated",
                    json!({"spec_key":spec,"rev":rev,"req_key":key}),
                )
            },
        )
    }

    pub fn remove_requirement(
        &self,
        audit: Audit<'_>,
        slug: &str,
        spec: &str,
        rev: i64,
        key: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        validate(slug, Some(spec), Some(rev))?;
        key.parse::<ReqKey>().map_err(|_| Error::Validation)?;
        self.write(
            Request {
                audit,
                slug,
                method: "DELETE",
                route: "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/reqs/{req_key}",
                path: json!({"slug":slug,"spec_key":spec,"rev":rev,"req_key":key}),
                body: json!({"confirm":true}),
            },
            |w| {
                let v = w.draft(spec, rev)?;
                let id = w.requirement(&v.id, key)?;
                w.db.execute("DELETE FROM criteria WHERE requirement_id=?", [&id])?;
                w.db.execute("DELETE FROM requirement_refs WHERE requirement_id=?", [&id])?;
                if w.db.execute("DELETE FROM requirements WHERE id=?", [&id])? != 1 {
                    return Err(Error::InvalidData);
                }
                w.finish_spec(
                    &v.id,
                    spec,
                    "spec.updated",
                    json!({"spec_key":spec,"rev":rev,"removed_req_key":key}),
                )
            },
        )
    }

    pub fn set_criteria(
        &self,
        audit: Audit<'_>,
        slug: &str,
        req: &str,
        mode: &str,
        items: &[Value],
    ) -> Result<Response, Error> {
        validate(slug, None, None)?;
        req.parse::<ReqKey>().map_err(|_| Error::Validation)?;
        let items = validate_criteria(mode, items)?;
        self.write(
            Request {
                audit,
                slug,
                method: "PUT",
                route: "/api/v1/projects/{slug}/reqs/{req_key}/criteria",
                path: json!({"slug":slug,"req_key":req}),
                body: json!({"mode":mode,"criteria":items}),
            },
            |w| {
                let (spec, rev, id): (String, i64, String) =
                    w.db.query_row(
                        "SELECT s.spec_key,v.rev,r.id FROM requirements r JOIN spec_revisions v
                 ON v.id=r.spec_rev_id AND v.project_id=r.project_id JOIN specs s
                 ON s.id=v.spec_id AND s.project_id=v.project_id WHERE r.project_id=? AND r.req_key=?",
                        params![w.project_id, req],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?
                    .ok_or(Error::NotFound)?;
                let v = w.draft(&spec, rev)?;
                // Resolve existing keys against the pre-edit set; a guessed fresh
                // key in a later item cannot update an earlier insertion.
                let mut old: HashSet<String> =
                    w.db.prepare("SELECT ac_key FROM criteria WHERE requirement_id=?")?
                        .query_map([&id], |r| r.get(0))?
                        .collect::<Result<_, _>>()?;
                let mut keys = Vec::new();
                for ac in &items {
                    if let Some(key) = ac["ac_key"].as_str() {
                        if !old.remove(key) {
                            return Err(Error::NotFound);
                        }
                        w.db.execute(
                            "UPDATE criteria SET kind=?,description=?,threshold=?,borderline_min=?,rule_json=?
                        WHERE requirement_id=? AND ac_key=?",
                            params![
                                field(ac, "kind")?,
                                field(ac, "description")?,
                                ac["threshold"].as_f64(),
                                ac["borderline_min"].as_f64(),
                                ac["rule_json"].to_string(),
                                id,
                                key
                            ],
                        )?;
                        keys.push(key.to_owned());
                    } else {
                        keys.push(w.insert_ac(&id, None, ac)?);
                    }
                }
                if mode == "replace" {
                    for omitted in old {
                        w.db.execute("DELETE FROM criteria WHERE requirement_id=? AND ac_key=?", params![id, omitted])?;
                    }
                }
                w.hash_requirement(&id)?;
                w.finish_spec(&v.id, &spec, "spec.updated", json!({"spec_key":spec,"rev":rev,"req_key":req,"ac_keys":keys}))?;
                Ok(json!({"ac_keys":keys}))
            },
        )
    }
}

fn validate_criteria(mode: &str, items: &[Value]) -> Result<Vec<Value>, Error> {
    if !matches!(mode, "append" | "replace") || items.is_empty() {
        return Err(Error::Validation);
    }
    let mut keys = HashSet::new();
    let mut seen = HashSet::new();
    let mut normalized = items.to_vec();
    for item in &mut normalized {
        let mut rule = item.as_object().ok_or(Error::Validation)?.clone();
        let description = rule.remove("description").ok_or(Error::Validation)?;
        if !description.as_str().is_some_and(|s| !s.trim().is_empty()) {
            return Err(Error::Validation);
        }
        if let Some(key) = rule.remove("ac_key") {
            let key = key
                .as_str()
                .ok_or(Error::Validation)?
                .parse::<AcKey>()
                .map_err(|_| Error::Validation)?;
            if mode != "replace" || !keys.insert(key.to_string()) {
                return Err(Error::Validation);
            }
        }
        let kind: CriterionKind =
            serde_json::from_value(rule.remove("kind").ok_or(Error::Validation)?)
                .map_err(|_| Error::Validation)?;
        if !rule.is_empty() {
            return Err(Error::Validation);
        }
        item["kind"] = json!(match kind {
            CriterionKind::Proof => "DETERMINISTIC",
            CriterionKind::Human => "HUMAN",
        });
        item["rule_json"] = json!({});
        if !seen.insert(item.to_string()) {
            return Err(Error::Validation);
        }
    }
    Ok(normalized)
}

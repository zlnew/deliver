//! Immutable references and project-scoped FTS search (TASK-010, REQ-DLV-002).
//!
//! The store holds reference metadata plus a capped text excerpt only — never
//! file bytes (CLI computes `sha256` locally; `uri` is a reference, not a copy).
//! References are immutable: the schema's `refs_no_UPDATE`/`refs_no_DELETE`
//! triggers reject mutation, and this module exposes no update/delete operation.
//!
//! VACUUM is banned here: `refs_fts` is an external-content FTS5 table keyed by
//! `refs.rowid`, so VACUUM could renumber rowids and silently desync the index.
//! Any future VACUUM must be part of a transactional rebuild (`INSERT INTO
//! refs_fts(refs_fts) VALUES('rebuild')` inside the same transaction) before
//! reads are served again (05-data-schema §6.7).
use crate::{Audit, Request, Response, Store, StoreError as Error};
use deliver_core::{
    canonical::Sha256Hex,
    cursor::{self, Binding, Cursor},
    types::RefKey,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::str::FromStr;
use ulid::Ulid;

const REFS: &str = "/api/v1/projects/{slug}/refs";
/// 256 KiB of UTF-8 bytes; mirrors the DDL CHECK on `refs.text_excerpt`.
const MAX_EXCERPT_BYTES: usize = 262_144;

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

const PROJECTION: &str = "json_object('id',r.id,'ref_key',r.ref_key,'project',p.slug,\
    'title',r.title,'version',r.version,'uri',r.uri,'sha256',r.sha256,\
    'created_by',r.created_by,'created_at',r.created_at";
const PROJECTION_FULL: &str = "json_object('id',r.id,'ref_key',r.ref_key,'project',p.slug,\
    'title',r.title,'version',r.version,'uri',r.uri,'sha256',r.sha256,\
    'text_excerpt',r.text_excerpt,'created_by',r.created_by,'created_at',r.created_at";

fn one_ref(
    db: &Connection,
    project_id: &str,
    id: &str,
    full: bool,
) -> Result<Option<Value>, Error> {
    let obj = if full { PROJECTION_FULL } else { PROJECTION };
    let raw: Option<String> = db
        .query_row(
            &format!(
                "SELECT {obj}) FROM refs r JOIN projects p ON p.id=r.project_id \
                 WHERE r.project_id=?1 AND r.id=?2"
            ),
            params![project_id, id],
            |r| r.get(0),
        )
        .optional()?;
    raw.map(|s| serde_json::from_str(&s).map_err(|_| Error::InvalidData))
        .transpose()
}

/// Quote a user FTS query safely: split on non-alphanumeric characters, wrap
/// each token as an FTS5 string (internal quotes doubled), and AND them.
/// Operators (`AND`, `OR`, `NEAR`, …), quotes and punctuation therefore become
/// literal search terms or separators — never FTS/SQL syntax. A query with no
/// alphanumeric token is rejected.
fn fts_query(query: &str) -> Result<String, Error> {
    let terms: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        return Err(Error::Validation);
    }
    Ok(terms.join(" AND "))
}

impl Store {
    /// Register a reference (REST §3.3 `ref_upsert`, MCP `ref_upsert`).
    ///
    /// Deduplication: an existing `(project_id, sha256)` row returns that
    /// reference unchanged with `created: false` in the data object — no new
    /// key is allocated and no event is emitted. The same digest in another
    /// project is a distinct reference. A genuinely new row allocates the
    /// next `REF-xxx` key, inserts metadata + excerpt (the insert trigger
    /// indexes it into `refs_fts`), and emits one `ref.added` event. File
    /// content itself is never accepted or stored.
    // Fields mirror the REST/MCP `ref_upsert` input shape exactly.
    #[allow(clippy::too_many_arguments)]
    pub fn add_ref(
        &self,
        audit: Audit<'_>,
        slug: &str,
        title: &str,
        version: &str,
        uri: Option<&str>,
        sha256: &str,
        text_excerpt: Option<&str>,
    ) -> Result<Response, Error> {
        validate_slug(slug)?;
        if title.trim().is_empty() || version.trim().is_empty() {
            return Err(Error::Validation);
        }
        if uri.is_some_and(|u| u.trim().is_empty()) {
            return Err(Error::Validation);
        }
        Sha256Hex::from_str(sha256).map_err(|_| Error::Validation)?;
        if text_excerpt.is_some_and(|t| t.len() > MAX_EXCERPT_BYTES) {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: REFS,
                path: json!({"slug": slug}),
                body: json!({
                    "title": title,
                    "version": version,
                    "uri": uri,
                    "sha256": sha256,
                    "text_excerpt": text_excerpt,
                }),
            },
            |w| {
                // Dedup check by (project_id, sha256) before allocating a key.
                let hit: Option<String> =
                    w.db.query_row(
                        "SELECT id FROM refs WHERE project_id=?1 AND sha256=?2",
                        params![w.project_id, sha256],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(id) = hit {
                    let mut data =
                        one_ref(w.db, &w.project_id, &id, true)?.ok_or(Error::InvalidData)?;
                    data["created"] = json!(false);
                    return Ok(data);
                }
                let key = w.allocate("REF")?;
                let id = Ulid::from_parts(w.millis, Ulid::generate().0).to_string();
                w.db.execute(
                    "INSERT INTO refs(id,project_id,ref_key,title,version,uri,sha256,\
                     text_excerpt,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    params![
                        id,
                        w.project_id,
                        key,
                        title,
                        version,
                        uri,
                        sha256,
                        text_excerpt,
                        w.audit.actor,
                        w.now
                    ],
                )?;
                w.event(
                    "ref.added",
                    &key,
                    &json!({"ref_key": key, "sha256": sha256}),
                )?;
                let mut data =
                    one_ref(w.db, &w.project_id, &id, true)?.ok_or(Error::InvalidData)?;
                data["created"] = json!(true);
                Ok(data)
            },
        )
    }

    /// Reference metadata plus its capped `text_excerpt` (REST §3.3 GET one).
    pub fn show_ref(&self, slug: &str, ref_key: &str) -> Result<Value, Error> {
        validate_slug(slug)?;
        RefKey::from_str(ref_key).map_err(|_| Error::Validation)?;
        let db = self.read_connection()?;
        let project_id: Option<String> = db
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(Error::NotFound);
        };
        let db = &db;
        // Inline key: validated REF form above, still bound as a parameter.
        let raw: Option<String> = db
            .query_row(
                &format!(
                    "SELECT {PROJECTION_FULL}) FROM refs r \
                     JOIN projects p ON p.id=r.project_id \
                     WHERE r.project_id=?1 AND r.ref_key=?2"
                ),
                params![project_id, ref_key],
                |r| r.get(0),
            )
            .optional()?;
        let raw = raw.ok_or(Error::NotFound)?;
        serde_json::from_str(&raw).map_err(|_| Error::InvalidData)
    }

    /// List or FTS-search one project's references (REST §3.3 GET collection).
    ///
    /// `query` searches title + text excerpt via `refs_fts`, always joined to
    /// `refs` and filtered by the resolved `project_id`, so hits never leak
    /// across projects. Rows are ordered by ref ULID ascending and paged with
    /// the shared cursor type (bound to slug, path and normalized `q`). List
    /// rows omit `text_excerpt`; [`Store::show_ref`] returns it.
    pub fn list_refs(
        &self,
        slug: &str,
        query: Option<&str>,
        limit: u16,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        if !(1..=200).contains(&limit) {
            return Err(Error::Validation);
        }
        validate_slug(slug)?;
        let match_expr = query.map(fts_query).transpose()?;
        let filters = json!({"q": query});
        let binding = Binding {
            project: Some(slug),
            path: REFS,
            filters: &filters,
        };
        let cursor = token
            .map(|t| cursor::decode(t, binding))
            .transpose()
            .map_err(|_| Error::Validation)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project_id: Option<String> = tx
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?;
        let Some(project_id) = project_id else {
            return Err(Error::NotFound);
        };
        let (sql, fts_param): (String, Option<String>) = match &match_expr {
            Some(expr) => (
                format!(
                    "SELECT {PROJECTION}) FROM refs_fts \
                     JOIN refs r ON r.rowid=refs_fts.rowid \
                     JOIN projects p ON p.id=r.project_id \
                     WHERE refs_fts MATCH ?2 AND r.project_id=?1 AND r.id>?3 \
                     ORDER BY r.id LIMIT ?4"
                ),
                Some(expr.clone()),
            ),
            None => (
                format!(
                    "SELECT {PROJECTION}) FROM refs r \
                     JOIN projects p ON p.id=r.project_id \
                     WHERE r.project_id=?1 AND r.id>?2 ORDER BY r.id LIMIT ?3"
                ),
                None,
            ),
        };
        let mut next = None;
        let refs: Vec<Value> = {
            let mut stmt = tx.prepare(&sql)?;
            let mut rows: Vec<Value> = Vec::new();
            if let Some(expr) = &fts_param {
                for row in stmt.query_map(params![project_id, expr, after, limit + 1], |r| {
                    r.get::<_, String>(0)
                })? {
                    rows.push(serde_json::from_str(&row?).map_err(|_| Error::InvalidData)?);
                }
            } else {
                for row in stmt.query_map(params![project_id, after, limit + 1], |r| {
                    r.get::<_, String>(0)
                })? {
                    rows.push(serde_json::from_str(&row?).map_err(|_| Error::InvalidData)?);
                }
            }
            if rows.len() > usize::from(limit) {
                rows.truncate(usize::from(limit));
                let last_id = rows
                    .last()
                    .and_then(|r| r["id"].as_str())
                    .ok_or(Error::InvalidData)?;
                next = Some(cursor::encode(
                    &Cursor::new(binding, last_id).map_err(|_| Error::InvalidData)?,
                ));
            }
            rows
        };
        Ok(json!({"ok": true, "data": {"refs": refs},
                  "meta": {"project": slug, "next_cursor": next}}))
    }
}

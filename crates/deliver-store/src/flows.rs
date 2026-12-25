//! The steps of a project, in versions that never change.
use crate::{Audit, Request, Response, Store, StoreError as Error, Write, write::IdTable};
use deliver_core::{canonical, flow::Flow};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

const ROUTE: &str = "/api/v1/projects/{slug}/flow";

fn read(db: &Connection, project: &str, version: Option<i64>) -> Result<Option<Value>, Error> {
    let raw: Option<String> = db
        .query_row(
            "SELECT json_object('version',f.version,'body',json(f.body_json),'body_hash',f.body_hash,
                'created_by',f.created_by,'created_at',f.created_at,
                'versions',(SELECT json_group_array(json_object('version',h.version,'body_hash',h.body_hash,
                    'created_by',h.created_by,'created_at',h.created_at) ORDER BY h.version)
                    FROM flows h WHERE h.project_id=f.project_id))
             FROM flows f WHERE f.project_id=?1 AND (?2 IS NULL OR f.version=?2)
             ORDER BY f.version DESC LIMIT 1",
            params![project, version],
            |r| r.get(0),
        )
        .optional()?;
    raw.map(|raw| serde_json::from_str(&raw).map_err(|_| Error::InvalidData))
        .transpose()
}

impl Store {
    /// Check the steps and save them as the next version. The same steps as
    /// the newest version add nothing.
    pub fn set_flow(&self, audit: Audit<'_>, slug: &str, body: &Value) -> Result<Response, Error> {
        Flow::parse(body).map_err(Error::InvalidFlow)?;
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: ROUTE,
                path: json!({"slug":slug}),
                body: json!({"flow":body}),
            },
            |w| w.save_flow(body),
        )
    }

    /// One version with its steps, plus the list of all versions.
    pub fn show_flow(&self, slug: &str, version: Option<i64>) -> Result<Value, Error> {
        if version.is_some_and(|v| v < 1) {
            return Err(Error::Validation);
        }
        let db = self.read_connection()?;
        let project: String = db
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?
            .ok_or(Error::NotFound)?;
        read(&db, &project, version)?.ok_or(Error::NotFound)
    }
}

impl Write<'_> {
    fn save_flow(&self, body: &Value) -> Result<Value, Error> {
        let hash = canonical::canonical_digest(body)
            .map_err(|_| Error::Validation)?
            .to_string();
        let newest = read(self.db, &self.project_id, None)?;
        if let Some(newest) = &newest
            && newest["body_hash"] == hash
        {
            return Ok(json!({"version":newest["version"],"body_hash":hash,"saved":false}));
        }
        let version = newest
            .map_or(Some(0), |f| f["version"].as_i64())
            .and_then(|v| v.checked_add(1))
            .ok_or(Error::InvalidData)?;
        self.db.execute(
            "INSERT INTO flows(id,project_id,version,body_json,body_hash,created_by,created_at)
             VALUES(?,?,?,?,?,?,?)",
            params![
                self.next_id(IdTable::Flows)?,
                self.project_id,
                version,
                body.to_string(),
                hash,
                self.audit.actor,
                self.now
            ],
        )?;
        self.event(
            "flow.saved",
            &format!("flow-{version}"),
            &json!({"version":version,"body_hash":hash}),
        )?;
        Ok(json!({"version":version,"body_hash":hash,"saved":true}))
    }
}

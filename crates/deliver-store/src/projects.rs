//! Project mutations and dashboard projections (REST §§2, 3.2).
use crate::{Audit, Request, Response, Store, StoreError as Error};
use deliver_core::cursor::{self, Binding, Cursor};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

const PROJECTS: &str = "/api/v1/projects";

fn validate(slug: &str) -> Result<(), Error> {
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

// Each parent link is qualified by project, not just by the global FK.
// A corrupt cross-project child cannot leak another dashboard's data.
const DASHBOARD: &str =
        "SELECT json_object('id',p.id,'slug',p.slug,'name',p.name,'description',p.description,
         'archived_at',p.archived_at,'created_at',p.created_at,'stats',json_object(
         'draft_specs',(SELECT count(*) FROM spec_revisions v WHERE v.project_id=p.id AND v.status='DRAFT'),
         'by_state',(SELECT json_group_object(state,n) FROM (
             SELECT t.public_state AS state,count(*) n FROM current_tasks t
             JOIN specs s ON s.id=t.spec_id AND s.project_id=t.project_id
             JOIN spec_revisions r ON r.id=t.spec_rev_id AND r.project_id=t.project_id AND r.spec_id=s.id
             WHERE t.project_id=p.id GROUP BY t.public_state)),
         'open_attention',(SELECT count(*) FROM attention_items a
             JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id
             WHERE a.project_id=p.id AND a.status='OPEN'),
         'latest_grants',(SELECT json_group_array(json_object('grant_key',grant_key,
             'task_key',task_key,'issued_at',issued_at,'mode',mode)) FROM (
             SELECT g.grant_key,t.task_key,g.issued_at,g.mode FROM delivery_grants g
             JOIN tasks t ON t.id=g.task_id AND t.project_id=g.project_id AND t.spec_rev_id=g.spec_rev_id
             JOIN spec_revisions r ON r.id=g.spec_rev_id AND r.project_id=g.project_id AND r.spec_id=t.spec_id
             WHERE g.project_id=p.id ORDER BY length(g.grant_key) DESC,g.grant_key DESC LIMIT 5))))
         FROM projects p";

fn project(db: &Connection, slug: &str) -> Result<Value, Error> {
    let raw: String = db
        .prepare_cached(&format!("{DASHBOARD} WHERE p.slug=?"))?
        .query_row([slug], |r| r.get(0))
        .optional()?
        .ok_or(Error::NotFound)?;
    serde_json::from_str(&raw).map_err(|_| Error::InvalidData)
}

impl Store {
    pub fn create_project(
        &self,
        audit: Audit<'_>,
        slug: &str,
        name: &str,
        description: Option<&str>,
    ) -> Result<Response, Error> {
        validate(slug)?;
        if name.trim().is_empty() {
            return Err(Error::Validation);
        }
        let mut body = json!({"slug":slug,"name":name});
        if let Some(text) = description {
            body["description"] = json!(text);
        }
        self.perform(
            Request {
                audit,
                slug,
                method: "POST",
                route: PROJECTS,
                path: json!({}),
                body,
            },
            true,
            |w| {
                let n = w.db.execute(
                    "INSERT INTO projects(id,slug,name,description,created_at)
                VALUES(?,?,?,?,?) ON CONFLICT(slug) DO NOTHING",
                    params![w.project_id, slug, name, description, w.now],
                )?;
                if n == 0 {
                    return Err(Error::Conflict);
                }
                w.event("project.created", slug, &json!({}))?;
                project(w.db, slug)
            },
        )
    }

    pub fn archive_project(
        &self,
        audit: Audit<'_>,
        slug: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        validate(slug)?;
        self.write(
            Request {
                audit,
                slug,
                method: "POST",
                route: "/api/v1/projects/{slug}/archive",
                path: json!({"slug":slug}),
                body: json!({"confirm":true}),
            },
            |w| {
                w.db.execute(
                    "UPDATE projects SET archived_at=? WHERE id=?",
                    params![w.now, w.project_id],
                )?;
                w.event("project.archived", slug, &json!({}))?;
                project(w.db, slug)
            },
        )
    }

    pub fn show_project(&self, slug: &str) -> Result<Value, Error> {
        validate(slug)?;
        project(&self.read_connection()?, slug)
    }

    /// List active projects in a single read snapshot. A configured project
    /// restriction is part of the cursor binding, never a post-page filter.
    pub fn list_projects(
        &self,
        restriction: Option<&str>,
        limit: u16,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        if !(1..=200).contains(&limit) {
            return Err(Error::Validation);
        }
        if let Some(slug) = restriction {
            validate(slug)?;
        }
        let binding = Binding {
            project: restriction,
            path: PROJECTS,
            filters: &json!({}),
        };
        let cursor = token
            .map(|t| cursor::decode(t, binding))
            .transpose()
            .map_err(|_| Error::Validation)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let mut stmt = tx.prepare(&format!(
            "{DASHBOARD} WHERE p.archived_at IS NULL AND p.id>?1
            AND (?2 IS NULL OR p.slug=?2) ORDER BY p.id LIMIT ?3"
        ))?;
        let mut projects: Vec<Value> = Vec::new();
        let mut next = None;
        for row in stmt.query_map(params![after, restriction, limit + 1], |r| {
            r.get::<_, String>(0)
        })? {
            let row = row?;
            if projects.len() == usize::from(limit) {
                let last = projects.last().ok_or(Error::InvalidData)?;
                let id = last["id"].as_str().ok_or(Error::InvalidData)?;
                next = Some(cursor::encode(
                    &Cursor::new(binding, id).map_err(|_| Error::InvalidData)?,
                ));
                break;
            }
            projects.push(serde_json::from_str(&row).map_err(|_| Error::InvalidData)?);
        }
        Ok(
            json!({"ok":true,"data":{"projects":projects},"meta":{"project":null,"next_cursor":next}}),
        )
    }
}

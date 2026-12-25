//! Blocking writer boundary. No network or callbacks into the store while
//! holding the lock. The one-slot writer returns Busy on local contention;
//! BEGIN IMMEDIATE waits at most the SQLite busy timeout across processes.
use crate::{Store, StoreError as Error, replay};
use deliver_core::types::ActorSource;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use time::OffsetDateTime;
use ulid::Ulid;

#[derive(Clone, Copy)]
pub struct Audit<'a> {
    pub actor: &'a str,
    pub source: ActorSource,
    pub key: Option<&'a str>,
}

/// Trusted operation metadata after authentication and normalization.
/// Path parameters include the slug; the route itself is a template.
pub struct Request<'a> {
    pub slug: &'a str,
    pub method: &'a str,
    pub route: &'a str,
    pub path: Value,
    pub body: Value,
    pub audit: Audit<'a>,
}

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub body: Value,
    pub replayed: bool,
}

pub struct Write<'a> {
    pub(crate) db: &'a Connection,
    pub(crate) project_id: String,
    pub(crate) audit: Audit<'a>,
    pub(crate) now: String,
    pub(crate) millis: u64,
}

/// Closed allowlist of tables whose ULID primary keys are allocated by
/// [`next_id_for`]. The SQL for each variant is a fixed literal here;
/// callers can never supply a table name.
#[derive(Clone, Copy)]
pub(crate) enum IdTable {
    Events,
    Projects,
    Refs,
    Specs,
    SpecRevisions,
    Requirements,
    Criteria,
    Webhooks,
    Outbox,
    Tasks,
    AttentionItems,
    Attestations,
    Grants,
    Flows,
    Steps,
}

impl IdTable {
    fn max_id_sql(self) -> &'static str {
        match self {
            Self::Events => "SELECT max(id) FROM events",
            Self::Projects => "SELECT max(id) FROM projects",
            Self::Refs => "SELECT max(id) FROM refs",
            Self::Specs => "SELECT max(id) FROM specs",
            Self::SpecRevisions => "SELECT max(id) FROM spec_revisions",
            Self::Requirements => "SELECT max(id) FROM requirements",
            Self::Criteria => "SELECT max(id) FROM criteria",
            Self::Webhooks => "SELECT max(id) FROM webhooks",
            Self::Outbox => "SELECT max(id) FROM webhook_outbox",
            Self::Tasks => "SELECT max(id) FROM tasks",
            Self::Attestations => "SELECT max(id) FROM attestations",
            Self::Steps => "SELECT max(id) FROM task_steps",
            Self::Flows => "SELECT max(id) FROM flows",
            Self::Grants => "SELECT max(id) FROM delivery_grants",
            Self::AttentionItems => "SELECT max(id) FROM attention_items",
        }
    }
}

/// The one monotonic ULID rule, shared by every id-ordered listing:
/// the candidate `(millis, random)` wins unless the table already holds
/// a greater-or-equal id, in which case its successor wins. This keeps
/// ids strictly increasing in insertion order even when several rows
/// share a millisecond or the clock moves backwards. A successor that
/// overflows the 128-bit ULID space, or a stored id that is not in
/// canonical ULID form, is [`Error::InvalidData`].
fn next_id_for(db: &Connection, millis: u64, table: IdTable) -> Result<String, Error> {
    let last: Option<String> = db.query_row(table.max_id_sql(), [], |r| r.get(0))?;
    let candidate = Ulid::from_parts(millis, Ulid::generate().0);
    let Some(last) = last else {
        return Ok(candidate.to_string());
    };
    let high = Ulid::from_string(&last).map_err(|_| Error::InvalidData)?;
    if high.to_string() != last {
        return Err(Error::InvalidData);
    }
    // Carry into the timestamp if the 80-bit random part overflows.
    let successor = high.0.checked_add(1).ok_or(Error::InvalidData)?;
    Ok(candidate.max(Ulid(successor)).to_string())
}

impl Write<'_> {
    /// Allocate the next time-sortable ULID for `table`: never below the
    /// successor of the table's current maximum id, and never below a
    /// fresh `(millis, random)` candidate. Callers pass only the closed
    /// [`IdTable`] allowlist, so no caller-controlled string reaches SQL.
    pub(crate) fn next_id(&self, table: IdTable) -> Result<String, Error> {
        next_id_for(self.db, self.millis, table)
    }

    pub fn allocate(&self, prefix: &str) -> Result<String, Error> {
        let n: i64 = self.db.query_row(
            "INSERT INTO project_counters(project_id,prefix,next_val) VALUES(?1,?2,2)
             ON CONFLICT(project_id,prefix) DO UPDATE SET next_val=next_val+1
             RETURNING next_val-1",
            params![self.project_id, prefix],
            |row| row.get(0),
        )?;
        Ok(format!("{prefix}-{n:03}"))
    }
}

pub(crate) fn timestamp(t: OffsetDateTime) -> String {
    let t = t.to_offset(time::UtcOffset::UTC);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        t.year(),
        u8::from(t.month()),
        t.day(),
        t.hour(),
        t.minute(),
        t.second(),
        t.millisecond()
    )
}

impl Store {
    /// Run a trusted project operation, atomically wrapping its data as a
    /// success envelope. Returning an error rolls back *all* effects.
    pub fn write(
        &self,
        r: Request<'_>,
        f: impl FnOnce(&Write<'_>) -> Result<Value, Error>,
    ) -> Result<Response, Error> {
        self.perform(r, false, f)
    }

    pub(crate) fn perform(
        &self,
        r: Request<'_>,
        create: bool,
        f: impl FnOnce(&Write<'_>) -> Result<Value, Error>,
    ) -> Result<Response, Error> {
        self.perform_scoped(r, create, false, f)
    }

    // Delivery bookkeeping must still drain project.archived. Only the
    // internal worker may opt in; public workflow writes stay read-only.
    pub(crate) fn perform_scoped(
        &self,
        r: Request<'_>,
        create: bool,
        delivery: bool,
        f: impl FnOnce(&Write<'_>) -> Result<Value, Error>,
    ) -> Result<Response, Error> {
        if r.audit.actor.trim().is_empty()
            || !matches!(r.method, "POST" | "PUT" | "DELETE")
            || !r.route.starts_with('/')
            || !r.path.is_object()
            || (!create && r.path["slug"] != r.slug)
        {
            return Err(Error::Validation);
        }
        self.transact_immediate(|db| {
            let time = (self.clock)();
            let millis = u64::try_from(time.unix_timestamp_nanos() / 1_000_000)
                .map_err(|_| Error::Validation)?;
            let (project_id, archived) = if create {
                (next_id_for(db, millis, IdTable::Projects)?, false)
            } else {
                db.query_row(
                    "SELECT id, archived_at IS NOT NULL FROM projects WHERE slug=?",
                    [r.slug],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?
                .ok_or(Error::NotFound)?
            };
            let w = Write {
                db,
                project_id,
                audit: r.audit,
                now: timestamp(time),
                millis,
            };
            let scope = if create { "global" } else { &w.project_id };
            let entry = replay::Entry::new(scope, &r)?;
            // A successful archive must still replay after the project locks.
            if let Some(hit) = entry.lookup(&w)? {
                return Ok(hit);
            }
            if archived && !delivery {
                return Err(Error::Archived);
            }
            let data = f(&w)?;
            let body = json!({
                "ok": true,
                "data": data,
                "meta": {"project": (!create).then_some(r.slug), "next_cursor": null}
            });
            let response = Response {
                body,
                status: 200,
                replayed: false,
            };
            entry.save(&w, time, &response)?;
            Ok(response)
        })
    }
}

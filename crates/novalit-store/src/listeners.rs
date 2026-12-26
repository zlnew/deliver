//! Only the live lease holder can acknowledge an event. No lock spans a command or network call.
use crate::{Store, StoreError as Error, read::project_id, write::timestamp};
use novalit_core::listener::Action;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use ulid::Ulid;

const LEASE_SECONDS: i64 = 15;
/// The task or the plan that event `e` is about. Null when it is about neither.
const TITLE: &str = "coalesce(
    (SELECT title FROM tasks WHERE project_id=e.project_id AND task_key=coalesce(e.payload->>'task_key',e.entity_key)),
    (SELECT title FROM specs WHERE project_id=e.project_id AND spec_key=coalesce(e.payload->>'spec_key',e.entity_key)))";

impl Store {
    pub fn listeners(&self, slug: &str) -> Result<Value, Error> {
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project = project_id(&tx, slug)?;
        let mut stmt = tx.prepare(&format!(
            "SELECT json_object(
             'name',l.name,'events',json(l.events),'limit',l.hourly_limit,
             'since',CASE WHEN l.expires<=?1 THEN strftime('%Y-%m-%dT%H:%M:%S.000Z',l.expires,'unixepoch') ELSE l.since END,
             'state',CASE WHEN l.expires<=?1 THEN 'AWAY' WHEN l.stopped THEN 'STOPPED'
             WHEN l.trying THEN 'TRYING' ELSE 'LISTENING' END,
             'heard', (SELECT json_object('type',e.type,'about',e.entity_key,'title',{TITLE},'at',e.created_at)
             FROM events e WHERE e.id=l.heard AND e.project_id=l.project_id),
             'behind',(SELECT count(*) FROM events WHERE project_id=l.project_id AND id>l.place
             AND type IN (SELECT value FROM json_each(l.events)))
             +(SELECT count(*) FROM lost_pulses WHERE project_id=l.project_id AND name=l.name AND again),
             'lost',(SELECT json_group_array(json_object('event_id',e.id,'type',e.type,'about',e.entity_key,'title',{TITLE},'at',p.at,'why',p.why) ORDER BY e.id)
             FROM lost_pulses p JOIN events e ON e.id=p.event_id AND e.project_id=p.project_id
             WHERE p.project_id=l.project_id AND p.name=l.name AND NOT p.again))
             FROM listeners l WHERE l.project_id=?2 ORDER BY name"))?;
        let rows = stmt.query_map(params![(self.clock)().unix_timestamp(), project], |r| {
            r.get::<_, String>(0)
        })?;
        let mut listeners = vec![];
        for row in rows {
            listeners.push(serde_json::from_str::<Value>(&row?).map_err(|_| Error::InvalidData)?);
        }
        Ok(json!({"listeners":listeners}))
    }

    pub fn again(&self, slug: &str, name: &str) -> Result<Value, Error> {
        self.transact_immediate(|db| {
            let project = project_id(db, slug)?;
            if db.execute(
                "UPDATE listeners SET stopped=0,calls='[]' WHERE project_id=? AND name=?",
                [&project, name],
            )? == 0
            {
                return Err(Error::NotFound);
            }
            db.execute(
                "UPDATE lost_pulses SET again=1 WHERE project_id=? AND name=?",
                [&project, name],
            )?;
            Ok(json!({"name":name,"again":true}))
        })
    }

    pub fn forget_listener(&self, slug: &str, name: &str) -> Result<Value, Error> {
        self.transact_immediate(|db| {
            let project = project_id(db, slug)?;
            let expires: i64 = db
                .query_row(
                    "SELECT expires FROM listeners WHERE project_id=? AND name=?",
                    [&project, name],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or(Error::NotFound)?;
            if expires > (self.clock)().unix_timestamp() {
                return Err(Error::Conflict);
            }
            db.execute(
                "DELETE FROM listeners WHERE project_id=? AND name=?",
                [&project, name],
            )?;
            Ok(json!({"name":name,"forgotten":true}))
        })
    }

    pub fn listen(&self, slug: &str, name: &str, action: &Action) -> Result<Value, Error> {
        if name.is_empty()
            || matches!(name, "." | "..")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(Error::Validation);
        }
        self.transact_immediate(|db| {
            let project = project_id(db, slug)?;
            let time = (self.clock)();
            let now = time.unix_timestamp();
            let until = now + LEASE_SECONDS;
            let lease = match action {
                Action::Start { events, limit } => {
                    if *limit == 0
                        || events.is_empty()
                        || events.iter().any(|e| !crate::events::active(e))
                    {
                        return Err(Error::Validation);
                    }
                    let id = Ulid::generate().to_string();
                    let changed = db.execute(
                        "INSERT INTO listeners(project_id,name,events,place,lease,expires,since,hourly_limit)
                         VALUES(?1,?2,?3,(SELECT coalesce(max(id),'') FROM events WHERE project_id=?1),?4,?5,?6,?7)
                         ON CONFLICT(project_id,name) DO UPDATE SET
                           events=excluded.events, lease=excluded.lease, expires=excluded.expires,
                           since=excluded.since, hourly_limit=excluded.hourly_limit, trying=0,
                           pending=CASE WHEN events=excluded.events THEN pending END
                         WHERE expires<=?8",
                        params![project, name, json!(events).to_string(), id, until, timestamp(time), limit, now],
                    )?;
                    if changed == 0 {
                        return Err(Error::Conflict);
                    }
                    check_limit(db, &project, name, now)?;
                    return Ok(json!({"lease":id}));
                }
                Action::Poll { lease }
                | Action::Renew { lease }
                | Action::Trying { lease }
                | Action::Finish { lease, .. }
                | Action::Release { lease } => lease,
            };
            // Expiry permits takeover. Only a new lease or deletion displaces the owner.
            let owned = db.execute(
                "UPDATE listeners SET expires=? WHERE project_id=? AND name=? AND lease=?",
                params![until, project, name, lease],
            )?;
            if owned == 0 {
                return Err(Error::Conflict);
            }
            match action {
                Action::Poll { .. } => return poll(db, &project, name),
                Action::Trying { .. } => {
                    db.execute("UPDATE listeners SET trying=1 WHERE project_id=? AND name=?", [&project, name])?;
                }
                Action::Release { .. } => {
                    db.execute("UPDATE listeners SET expires=?,lease=? WHERE project_id=? AND name=?", params![now, Ulid::generate().to_string(), project, name])?;
                }
                Action::Finish { event_id, reason, .. } => {
                    // Replaying a loss never rewinds the normal cursor.
                    let changed = db.execute(
                        "UPDATE listeners SET place=max(place,?1),heard=?1,pending=NULL,trying=0,
                           calls=json_insert(calls,'$[#]',?2)
                         WHERE project_id=?3 AND name=?4 AND pending=?1",
                        params![event_id, now, project, name],
                    )?;
                    if changed == 0 {
                        // A committed Finish can lose its reply. Never count it twice.
                        let acknowledged: bool = db.query_row(
                            "SELECT pending IS NULL AND heard IS ? FROM listeners WHERE project_id=? AND name=?",
                            params![event_id, project, name], |row| row.get(0),
                        )?;
                        return if acknowledged { Ok(json!({})) } else { Err(Error::Conflict) };
                    }
                    if let Some(why) = reason {
                        db.execute(
                            "INSERT OR REPLACE INTO lost_pulses(project_id,name,event_id,at,why)
                             VALUES(?,?,?,?,?)",
                            params![project, name, event_id, timestamp(time), why.to_string()],
                        )?;
                    } else {
                        db.execute(
                            "DELETE FROM lost_pulses WHERE project_id=? AND name=? AND event_id=?",
                            params![project, name, event_id],
                        )?;
                    }
                    check_limit(db, &project, name, now)?;
                }
                Action::Renew { .. } | Action::Start { .. } => {}
            }
            Ok(json!({}))
        })
    }
}

// Dropping old timestamps never clears a stop. Only an explicit retry can do that.
fn check_limit(db: &Connection, project: &str, name: &str, now: i64) -> Result<(), Error> {
    db.execute(
        "UPDATE listeners SET calls=(
            SELECT json_group_array(value) FROM json_each(calls) WHERE value>?
         ) WHERE project_id=? AND name=?",
        params![now - 3600, project, name],
    )?;
    db.execute(
        "UPDATE listeners SET stopped=1
         WHERE project_id=? AND name=? AND json_array_length(calls)>=hourly_limit",
        [project, name],
    )?;
    Ok(())
}

fn poll(db: &Connection, project: &str, name: &str) -> Result<Value, Error> {
    let stopped: bool = db.query_row(
        "SELECT stopped FROM listeners WHERE project_id=? AND name=?",
        [project, name],
        |r| r.get(0),
    )?;
    if stopped {
        return Ok(json!({"stopped":true}));
    }
    // An interrupted delivery comes first, then requested replays, then new events.
    let sql = format!(
        "{} JOIN listeners l ON l.project_id=e.project_id
         WHERE l.project_id=? AND l.name=? AND e.id=coalesce(
            l.pending,
            (SELECT min(event_id) FROM lost_pulses
             WHERE project_id=l.project_id AND name=l.name AND again),
            (SELECT min(id) FROM events WHERE project_id=l.project_id AND id>l.place
             AND type IN (SELECT value FROM json_each(l.events)))
         )",
        crate::read::EVENT_SELECT
    );
    let raw: Option<String> = db
        .query_row(&sql, [project, name], |r| r.get(1))
        .optional()?;
    let event = match raw {
        None => Value::Null,
        Some(raw) => {
            let event: Value = serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?;
            db.execute(
                "UPDATE listeners SET pending=? WHERE project_id=? AND name=?",
                params![event["event_id"].as_str(), project, name],
            )?;
            event
        }
    };
    Ok(json!({"event":event,"stopped":false}))
}

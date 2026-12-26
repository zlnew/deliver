//! Durable project notifications (REST §§3.9, 5). Only the worker receives
//! lease tokens. No secret resolution or network operations in this crate.
use crate::{
    Audit, Request, Response, Store, StoreError as Error, Write,
    events::TYPES,
    write::{IdTable, timestamp},
};
use novalit_core::{
    cursor::{self, Binding, Cursor},
    types::{ActorSource, WebhookStatus, WhKey},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use time::{Duration, OffsetDateTime};
use ulid::Ulid;

const HOOKS: &str = "/api/v1/projects/{slug}/webhooks";
const OUTBOX: &str = "/api/v1/projects/{slug}/webhooks/outbox";
const HOOK: &str = "json_object('id',h.id,'project',p.slug,'wh_key',h.wh_key,'url',h.url,
    'events',json(h.events_json),'secret_ref',h.secret_ref,
    'enabled',json(iif(h.enabled,'true','false')),'created_at',h.created_at)";

// Conservative HTTPS subset: ASCII DNS/IPv4 or bracketed IPv6, optional
// decimal port and path. No userinfo, query credentials, fragment, whitespace
// or backslashes (authority reinterpretation by browser-style URL parsers).
fn destination(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("https")
        || !url.bytes().all(|b| b.is_ascii_graphic())
        || url.contains(['\\', '?', '#'])
    {
        return false;
    }
    let authority = rest.split('/').next().unwrap_or_default();
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !authority.ends_with(']') => (h, Some(p)),
        _ => (authority, None),
    };
    if port.is_some_and(|p| !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u16>().is_err()) {
        return false;
    }
    if let Some(ip) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return ip.parse::<std::net::Ipv6Addr>().is_ok();
    }
    let host = host.strip_suffix('.').unwrap_or(host);
    if host.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return host.parse::<std::net::Ipv4Addr>().is_ok();
    }
    host.len() <= 253
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn reference(s: &str) -> bool {
    s.strip_prefix("env:").is_some_and(|name| {
        name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

fn hook(w: &Write<'_>, key: &str) -> Result<Value, Error> {
    let sql = format!(
        "SELECT {HOOK} FROM webhooks h JOIN projects p ON p.id=h.project_id
                 WHERE h.project_id=? AND h.wh_key=?"
    );
    let raw: String =
        w.db.query_row(&sql, params![w.project_id, key], |r| r.get(0))?;
    serde_json::from_str(&raw).map_err(|_| Error::InvalidData)
}

impl Store {
    pub fn add_webhook(
        &self,
        audit: Audit<'_>,
        slug: &str,
        url: &str,
        events: &[&str],
        secret_ref: &str,
    ) -> Result<Response, Error> {
        if !destination(url)
            || !reference(secret_ref)
            || events.is_empty()
            || (events != ["*"]
                && events
                    .iter()
                    .enumerate()
                    .any(|(i, e)| !TYPES.contains(e) || events[..i].contains(e)))
        {
            return Err(Error::Validation);
        }
        self.write(
            Request {
                slug,
                audit,
                route: HOOKS,
                method: "POST",
                path: json!({"slug":slug}),
                body: json!({"url":url,"events":events,"secret_ref":secret_ref}),
            },
            |w| {
                let key = w.allocate("WH")?;
                w.db.execute(
                    "INSERT INTO
                 webhooks(id,project_id,wh_key,url,events_json,secret_ref,created_at)
                 VALUES(?,?,?,?,?,?,?)",
                    params![
                        w.next_id(IdTable::Webhooks)?,
                        w.project_id,
                        key,
                        url,
                        json!(events).to_string(),
                        secret_ref,
                        w.now
                    ],
                )?;
                w.event("webhook.added", &key, &json!({}))?;
                hook(w, &key)
            },
        )
    }

    pub fn remove_webhook(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        confirm: bool,
    ) -> Result<Response, Error> {
        if !confirm {
            return Err(Error::ConfirmRequired);
        }
        key.parse::<WhKey>().map_err(|_| Error::Validation)?;
        self.write(
            Request {
                slug,
                audit,
                route: "/api/v1/projects/{slug}/webhooks/{wh_key}",
                method: "DELETE",
                path: json!({"slug":slug,"wh_key":key}),
                body: json!({"confirm":true}),
            },
            |w| {
                let id: String =
                    w.db.query_row(
                        "UPDATE webhooks SET enabled=0 WHERE project_id=? AND wh_key=?
                 RETURNING id",
                        params![w.project_id, key],
                        |r| r.get(0),
                    )
                    .optional()?
                    .ok_or(Error::NotFound)?;
                w.db.execute(
                    "UPDATE webhook_outbox SET status='DEAD' WHERE webhook_id=? AND
                 status='PENDING'",
                    [id],
                )?;
                w.event("webhook.removed", key, &json!({}))?;
                hook(w, key)
            },
        )
    }

    pub fn flush_webhooks(
        &self,
        audit: Audit<'_>,
        slug: &str,
        retry_dead: bool,
    ) -> Result<Response, Error> {
        self.write(
            Request {
                slug,
                audit,
                route: "/api/v1/projects/{slug}/webhooks/flush",
                method: "POST",
                path: json!({"slug":slug}),
                body: json!({"retry_dead":retry_dead}),
            },
            |w| {
                let queued = w.db.execute(
                    "UPDATE webhook_outbox SET next_attempt_at=?,
                 attempts=iif(status='DEAD',0,attempts),
                 last_error=iif(status='DEAD',NULL,last_error),status='PENDING'
                 WHERE webhook_id IN (SELECT id FROM webhooks WHERE project_id=? AND
                 enabled) AND (status='PENDING' OR (? AND status='DEAD'))",
                    params![w.now, w.project_id, retry_dead],
                )?;
                w.event("webhook.flushed", slug, &json!({}))?;
                Ok(json!({"queued":queued}))
            },
        )
    }

    pub fn list_webhooks(
        &self,
        slug: &str,
        limit: u16,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        self.hook_page(slug, limit, token, HOOKS, None)
    }

    pub fn list_outbox(
        &self,
        slug: &str,
        status: Option<&str>,
        limit: u16,
        token: Option<&str>,
    ) -> Result<Value, Error> {
        if status.is_some_and(|s| s.parse::<WebhookStatus>().is_err()) {
            return Err(Error::Validation);
        }
        self.hook_page(slug, limit, token, OUTBOX, status)
    }

    fn hook_page(
        &self,
        slug: &str,
        limit: u16,
        token: Option<&str>,
        path: &str,
        status: Option<&str>,
    ) -> Result<Value, Error> {
        if !(1..=200).contains(&limit) {
            return Err(Error::Validation);
        }
        let (name, filters, sql) = if path == HOOKS {
            (
                "webhooks",
                json!({}),
                format!(
                    "SELECT {HOOK} FROM webhooks h JOIN projects p ON p.id=h.project_id
                 WHERE h.project_id=?1 AND h.id>?2 ORDER BY h.id LIMIT ?3"
                ),
            )
        } else {
            (
                "outbox",
                json!({"status":status}),
                "SELECT json_object('id',o.id,'wh_key',h.wh_key,'event_id',o.event_id,
                 'event_type',e.type,'task_key',coalesce(t.task_key,u.task_key),
                 'task_title',coalesce(t.title,u.title),'status',o.status,'attempts',o.attempts,
                 'lease_until',o.lease_until,'next_attempt_at',o.next_attempt_at,
                 'last_error',o.last_error,'sent_at',o.sent_at,'created_at',o.created_at)
                 FROM webhook_outbox o JOIN webhooks h ON h.id=o.webhook_id
                 JOIN events e ON e.id=o.event_id AND e.project_id=h.project_id
                 LEFT JOIN tasks t ON t.project_id=e.project_id AND t.task_key=e.entity_key
                 LEFT JOIN tasks u ON u.project_id=e.project_id AND u.task_key=json_extract(e.payload,'$.task_key')
                 WHERE h.project_id=?1 AND o.id>?2 AND (?4 IS NULL OR o.status=?4) ORDER BY
                 o.id LIMIT ?3"
                    .to_owned(),
            )
        };
        let binding = Binding {
            project: Some(slug),
            path,
            filters: &filters,
        };
        let cursor = token
            .map(|t| cursor::decode(t, binding))
            .transpose()
            .map_err(|_| Error::Validation)?;
        let after = cursor.as_ref().map_or("", Cursor::last_id);
        let mut db = self.read_connection()?;
        let tx = db.transaction()?;
        let project: String = tx
            .query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
            .optional()?
            .ok_or(Error::NotFound)?;
        let mut stmt = tx.prepare(&sql)?;
        let args = params![project, after, limit + 1, status];
        let mut rows = stmt.query(&args[..stmt.parameter_count()])?;
        let mut data: Vec<Value> = Vec::new();
        let mut next = None;
        while let Some(row) = rows.next()? {
            if data.len() == usize::from(limit) {
                let id = data
                    .last()
                    .and_then(|v| v["id"].as_str())
                    .ok_or(Error::InvalidData)?;
                next = Some(cursor::encode(
                    &Cursor::new(binding, id).map_err(|_| Error::InvalidData)?,
                ));
                break;
            }
            data.push(
                serde_json::from_str(&row.get::<_, String>(0)?).map_err(|_| Error::InvalidData)?,
            );
        }
        Ok(json!({"ok":true,"data":{(name):data},"meta":{"project":slug,"next_cursor":next}}))
    }
}

/// One committed delivery. `event` is the SSE object; the sender attaches
/// grant detail for task.delivered/grant.issued and resolves secret_ref.
pub struct Delivery {
    pub id: String,
    pub lease_token: String,
    pub lease_until: String,
    pub attempts: u8,
    pub url: String,
    pub secret_ref: String,
    pub event: Value,
}

fn after(w: &Write<'_>, seconds: i64) -> Result<String, Error> {
    let now = OffsetDateTime::from_unix_timestamp_nanos(i128::from(w.millis) * 1_000_000)
        .map_err(|_| Error::Validation)?;
    Ok(timestamp(
        now.checked_add(Duration::seconds(seconds))
            .ok_or(Error::Validation)?,
    ))
}

impl Store {
    // A worker transition is neither a workflow mutation nor a replayable
    // HTTP request. Keep the same writer, project lookup and clock boundary.
    fn delivery_write<T>(
        &self,
        slug: &str,
        op: impl FnOnce(&Write<'_>) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let mut result = None;
        self.perform_scoped(
            Request {
                slug,
                method: "POST",
                route: "/internal/delivery",
                path: json!({"slug":slug}),
                body: Value::Null,
                audit: Audit {
                    actor: "system",
                    source: ActorSource::System,
                    key: None,
                },
            },
            false,
            true,
            |w| {
                result = Some(op(w)?);
                Ok(Value::Null)
            },
        )?;
        result.ok_or(Error::InvalidData)
    }

    /// Claim one row per transaction, in insertion order. No network I/O
    /// until this returns. A crash leaves a reclaimable 60-second lease.
    pub fn claim_delivery(&self, slug: &str) -> Result<Option<Delivery>, Error> {
        self.delivery_write(slug, |w| {
            w.db.execute(
                "UPDATE webhook_outbox SET
                 status='DEAD',lease_token=NULL,lease_until=NULL,
                 last_error='lease expired'
                 WHERE status='DELIVERING' AND lease_until<=?1
                 AND EXISTS (SELECT 1 FROM webhooks h WHERE h.project_id=?2
                   AND h.id=webhook_outbox.webhook_id
                   AND (webhook_outbox.attempts=6 OR NOT h.enabled))",
                params![w.now, w.project_id],
            )?;
            let id: Option<String> =
                w.db.query_row(
                    "SELECT o.id FROM webhook_outbox o JOIN webhooks h ON h.id=o.webhook_id
                 WHERE h.project_id=?1 AND h.enabled AND o.attempts<6 AND
                 ((o.status='PENDING' AND o.next_attempt_at<=?2) OR
                 (o.status='DELIVERING' AND o.lease_until<=?2)) ORDER BY o.id LIMIT 1",
                    params![w.project_id, w.now],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(id) = id else { return Ok(None) };
            let lease_token = Ulid::generate().to_string();
            let lease_until = after(w, 60)?;
            w.db.execute(
                "UPDATE webhook_outbox SET
                 status='DELIVERING',lease_token=?,lease_until=?,attempts=attempts+1
                 WHERE id=?",
                params![lease_token, lease_until, id],
            )?;
            let (url, secret_ref, attempts, raw): (String, String, u8, String) = w.db.query_row(
                "SELECT
                 h.url,h.secret_ref,o.attempts,
                 json_object('event_id',e.id,'project',p.slug,'type',e.type,
                 'entity_key',e.entity_key,'actor',e.actor,'source',e.source,
                 'payload',json(e.payload),'created_at',e.created_at)
                 FROM webhook_outbox o JOIN webhooks h ON h.id=o.webhook_id JOIN
                 projects p ON p.id=h.project_id JOIN events e ON e.id=o.event_id AND
                 e.project_id=p.id WHERE o.id=? AND p.id=?",
                params![id, w.project_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            let event = serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?;
            Ok(Some(Delivery {
                id,
                lease_token,
                lease_until,
                attempts,
                url,
                secret_ref,
                event,
            }))
        })
    }

    /// Pass true only for 2xx. Never accept free-form transport errors:
    /// those may contain secrets. Conflict means the claim is no longer live.
    pub fn complete_delivery(
        &self,
        slug: &str,
        id: &str,
        token: &str,
        success: bool,
    ) -> Result<(), Error> {
        self.delivery_write(slug, |w| {
            let (attempts, enabled): (u8, bool) =
                w.db.query_row(
                    "SELECT o.attempts,h.enabled FROM webhook_outbox o JOIN webhooks h ON
                 h.id=o.webhook_id WHERE h.project_id=? AND o.id=? AND
                 o.status='DELIVERING' AND o.lease_token=? AND o.lease_until>?",
                    params![w.project_id, id, token, w.now],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
                .ok_or(Error::Conflict)?;
            let (status, due) = if success {
                ("SENT", None)
            } else if !enabled || attempts == 6 {
                ("DEAD", None)
            } else {
                let delay = match attempts {
                    1 => 5,
                    2 => 30,
                    3 => 120,
                    4 => 600,
                    5 => 3600,
                    _ => return Err(Error::InvalidData),
                };
                ("PENDING", Some(after(w, delay)?))
            };
            let changed = w.db.execute(
                "UPDATE webhook_outbox SET status=?,lease_token=NULL,lease_until=NULL,
                 sent_at=?,last_error=?,next_attempt_at=coalesce(?,next_attempt_at)
                 WHERE id=? AND status='DELIVERING' AND lease_token=? AND lease_until>?",
                params![
                    status,
                    success.then_some(&w.now),
                    (!success).then_some("delivery failed"),
                    due,
                    id,
                    token,
                    w.now
                ],
            )?;
            if changed != 1 {
                return Err(Error::Conflict);
            }
            Ok(())
        })
    }
}

//! REST §2: expiry and response persistence share the mutation transaction.
use crate::{Request, Response, StoreError as Error, Write, write::timestamp};
use deliver_core::canonical::request_digest;
use rusqlite::{OptionalExtension, params};
use time::{Duration, OffsetDateTime};

pub(crate) struct Entry<'a> {
    scope: String,
    key: Option<&'a str>,
    hash: String,
}

impl<'a> Entry<'a> {
    pub fn new(project: &str, r: &Request<'a>) -> Result<Self, Error> {
        let key = r.audit.key;
        let mut hash = String::new();
        if let Some(k) = key {
            if !(1..=128).contains(&k.len())
                || !k
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
            {
                return Err(Error::Validation);
            }
            hash = request_digest(&r.path, &r.body, r.audit.actor, &r.audit.source.to_string())
                .map_err(|_| Error::Validation)?
                .to_string();
        }
        Ok(Self {
            scope: format!("{project}:{}:{}", r.method, r.route),
            key,
            hash,
        })
    }

    pub fn lookup(&self, w: &Write<'_>) -> Result<Option<Response>, Error> {
        if let Some(key) = self.key {
            w.db.execute(
                "DELETE FROM idempotency_keys WHERE scope=? AND idem_key=? AND expires_at<=?",
                params![self.scope, key, w.now],
            )?;
        }
        w.db.execute(
            "DELETE FROM idempotency_keys WHERE rowid IN
            (SELECT rowid FROM idempotency_keys WHERE expires_at<=? ORDER BY expires_at LIMIT 100)",
            [&w.now],
        )?;
        let Some(key) = self.key else { return Ok(None) };
        let row =
            w.db.query_row(
                "SELECT request_hash,status_code,response_json FROM idempotency_keys
            WHERE scope=? AND idem_key=?",
                [self.scope.as_str(), key],
                |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get::<_, String>(2)?)),
            )
            .optional()?;
        let Some((hash, status, raw)) = row else {
            return Ok(None);
        };
        if hash != self.hash {
            return Err(Error::IdempotencyConflict);
        }
        let body = serde_json::from_str(&raw).map_err(|_| Error::InvalidData)?;
        Ok(Some(Response {
            body,
            status,
            replayed: true,
        }))
    }

    pub fn save(
        &self,
        w: &Write<'_>,
        time: OffsetDateTime,
        response: &Response,
    ) -> Result<(), Error> {
        if let Some(key) = self.key {
            let expires = timestamp(
                time.checked_add(Duration::hours(24))
                    .ok_or(Error::Validation)?,
            );
            w.db.execute(
                "INSERT INTO idempotency_keys
                (scope,idem_key,request_hash,status_code,response_json,created_at,expires_at)
                VALUES (?,?,?,?,?,?,?)",
                params![
                    self.scope,
                    key,
                    self.hash,
                    response.status,
                    response.body.to_string(),
                    w.now,
                    expires
                ],
            )?;
        }
        Ok(())
    }
}

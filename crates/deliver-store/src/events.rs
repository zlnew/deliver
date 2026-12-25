//! Append an event and fan out only to matching, enabled project hooks.
use crate::{StoreError as Error, Write, write::IdTable};
use rusqlite::params;
use serde_json::Value;

// REST §4
pub(crate) const TYPES: &[&str] = &[
    "project.created",
    "project.archived",
    "flow.saved",
    "step.taken",
    "step.timeout",
    "step.ended",
    "ref.added",
    "spec.drafted",
    "spec.updated",
    "spec.approved",
    "spec.drift_detected",
    "task.created",
    "task.ready",
    "task.dispatched",
    "task.claimed",
    "task.artifact_submitted",
    "task.artifact_changed",
    "task.evaluating",
    "task.delivered",
    "task.rejected",
    "task.canceled",
    "attestation.submitted",
    "attestation.voided",
    "attention.opened",
    "attention.updated",
    "attention.resolved",
    "grant.issued",
    "webhook.added",
    "webhook.removed",
    "webhook.flushed",
];

impl Write<'_> {
    fn next_event(&self) -> Result<String, Error> {
        self.next_id(IdTable::Events)
    }

    pub fn event(&self, kind: &str, entity: &str, payload: &Value) -> Result<String, Error> {
        if !TYPES.contains(&kind) || entity.is_empty() || !payload.is_object() {
            return Err(Error::Validation);
        }
        let id = self.next_event()?;
        self.db.execute(
            "INSERT INTO events(id,project_id,type,entity_key,actor,source,payload,created_at)
            VALUES(?,?,?,?,?,?,?,?)",
            params![
                id,
                self.project_id,
                kind,
                entity,
                self.audit.actor,
                self.audit.source.to_string(),
                payload.to_string(),
                self.now
            ],
        )?;
        let mut hooks = self.db.prepare_cached(
            "SELECT id FROM webhooks
            WHERE project_id=? AND enabled=1 AND EXISTS
            (SELECT 1 FROM json_each(events_json) WHERE value IN ('*',?))",
        )?;
        let mut insert = self.db.prepare_cached(
            "INSERT INTO webhook_outbox
             (id,webhook_id,event_id,status,next_attempt_at,created_at)
             VALUES(?,?,?,'PENDING',?4,?4)",
        )?;
        for hook in hooks.query_map([self.project_id.as_str(), kind], |r| r.get::<_, String>(0))? {
            insert.execute(params![self.next_id(IdTable::Outbox)?, hook?, id, self.now])?;
        }
        Ok(id)
    }
}

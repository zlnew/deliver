//! Append a project event.
use crate::{StoreError as Error, Write, write::IdTable};
use rusqlite::params;
use serde_json::Value;

// REST §4
pub(crate) const TYPES: &[&str] = &[
    "project.created",
    "project.archived",
    "spec.drafted",
    "spec.updated",
    "spec.proposed",
    "spec.revision_requested",
    "spec.rejected",
    "spec.proven",
    "task.asked",
    "task.answered",
    "spec.approved",
    "spec.drift_detected",
    "task.created",
    "task.artifact_submitted",
    "task.artifact_changed",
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

// Historical webhook events remain searchable after their sender is removed.
pub(crate) fn active(kind: &str) -> bool {
    TYPES.contains(&kind) && !kind.starts_with("webhook.")
}

impl Write<'_> {
    fn next_event(&self) -> Result<String, Error> {
        self.next_id(IdTable::Events)
    }

    pub fn event(&self, kind: &str, entity: &str, payload: &Value) -> Result<String, Error> {
        if !active(kind) || entity.is_empty() || !payload.is_object() {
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
        Ok(id)
    }
}

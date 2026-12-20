//! One OPEN item per task. Keep the caller's event ordering on resolution.
use crate::{StoreError as Error, Write, write::IdTable};
use deliver_core::types::{AttentionDecision, AttentionReason};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

impl Write<'_> {
    pub(crate) fn open_attention(
        &self,
        task: &str,
        key: &str,
        mut reasons: Vec<Value>,
    ) -> Result<String, Error> {
        let open: Option<(String, String, String)> = self
            .db
            .query_row(
                "SELECT project_id,atn_key,reasons_json FROM attention_items WHERE task_id=? AND
             status='OPEN'",
                [task],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (kind, atn) = if let Some((project, atn, raw)) = open {
            if project != self.project_id {
                return Err(Error::InvalidData);
            }
            for reason in
                serde_json::from_str::<Vec<Value>>(&raw).map_err(|_| Error::InvalidData)?
            {
                reason["code"]
                    .as_str()
                    .ok_or(Error::InvalidData)?
                    .parse::<AttentionReason>()
                    .map_err(|_| Error::InvalidData)?;
                if !reasons
                    .iter()
                    .any(|new| new["code"] == reason["code"] && new["ac_key"] == reason["ac_key"])
                {
                    reasons.push(reason)
                }
            }
            self.db.execute(
                "UPDATE attention_items SET reasons_json=? WHERE project_id=? AND atn_key=? AND
             status='OPEN'",
                params![json!(reasons).to_string(), self.project_id, atn],
            )?;
            ("attention.updated", atn)
        } else {
            let atn = self.allocate("ATN")?;
            self.db.execute(
                "INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,
             created_at) VALUES(?,?,?,?,?,'OPEN',?)",
                params![
                    self.next_id(IdTable::AttentionItems)?,
                    self.project_id,
                    atn,
                    task,
                    json!(reasons).to_string(),
                    self.now
                ],
            )?;
            ("attention.opened", atn)
        };
        self.event(
            kind,
            &atn,
            &json!({"task_key":key,"attention_key":atn,"reasons":reasons}),
        )?;

        Ok(atn)
    }
    pub(crate) fn resolve_open(
        &self,
        task: &str,
        attention: Option<&str>,
        decision: AttentionDecision,
        comment: Option<&str>,
    ) -> Result<Option<String>, Error> {
        Ok(self
            .db
            .query_row(
                "UPDATE attention_items SET status='RESOLVED',decision=?,comment=?,resolved_by=?,
             resolved_src=?,resolved_at=?
             WHERE project_id=? AND task_id=? AND status='OPEN' AND (?8 IS NULL OR atn_key=?8)
             RETURNING atn_key",
                params![
                    decision.to_string(),
                    comment,
                    self.audit.actor,
                    self.audit.source.to_string(),
                    self.now,
                    self.project_id,
                    task,
                    attention
                ],
                |r| r.get(0),
            )
            .optional()?)
    }
}

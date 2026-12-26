//! Diagnostics (REST §3.1, TASK-016). Read-only: only read-safe PRAGMAs
//! (`quick_check`, `journal_mode`, `page_count`, `freelist_count`,
//! `page_size`, `wal_autocheckpoint`); never `wal_checkpoint`, which can
//! write. Grant-chain status reuses [`Store::verify_grants`] per project.
use crate::{Store, StoreError as Error};
use serde_json::{Value, json};

impl Store {
    /// Liveness only (REST §3.1): trivially ok, touches nothing.
    pub fn health(&self) -> Value {
        json!({"ok": true})
    }

    /// Schema version, quick check, WAL/page stats, grant-chain verdict
    /// (all projects; first broken grant key + its project when broken)
    /// and total outbox counts by status.
    pub fn doctor(&self) -> Result<Value, Error> {
        let mut db = self.read_connection()?;
        let quick: Vec<String> = {
            let mut stmt = db.prepare("PRAGMA quick_check")?;
            let mut rows = stmt.query([])?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                out.push(row.get::<_, String>(0)?);
            }
            out
        };
        let quick_check: Value = if quick.len() == 1 && quick[0] == "ok" {
            json!("ok")
        } else {
            json!(quick)
        };
        let journal_mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
        let page_count: i64 = db.query_row("PRAGMA page_count", [], |r| r.get(0))?;
        let freelist_count: i64 = db.query_row("PRAGMA freelist_count", [], |r| r.get(0))?;
        let page_size: i64 = db.query_row("PRAGMA page_size", [], |r| r.get(0))?;
        let wal_autocheckpoint: i64 =
            db.query_row("PRAGMA wal_autocheckpoint", [], |r| r.get(0))?;
        let wal_bytes: u64 = self.path().map_or(0, |path| {
            std::fs::metadata(format!("{}-wal", path.display())).map_or(0, |m| m.len())
        });
        let (schema_version, outbox, slugs) = {
            let tx = db.transaction()?;
            let schema_version: i64 = tx.query_row(
                "SELECT coalesce(max(version),0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )?;
            let mut outbox = json!({"PENDING": 0, "DELIVERING": 0, "SENT": 0, "DEAD": 0});
            {
                let mut stmt =
                    tx.prepare("SELECT status,count(*) FROM webhook_outbox GROUP BY status")?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let status: String = row.get(0)?;
                    let count: i64 = row.get(1)?;
                    outbox[status] = json!(count);
                }
            }
            let slugs: Vec<String> = tx
                .prepare("SELECT slug FROM projects ORDER BY slug")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<Result<_, _>>()?;
            (schema_version, outbox, slugs)
        };
        drop(db);
        let mut result = json!({
            "schema_version": schema_version,
            "quick_check": quick_check,
            "wal": {
                "journal_mode": journal_mode,
                "page_count": page_count,
                "freelist_count": freelist_count,
                "page_size": page_size,
                "wal_autocheckpoint": wal_autocheckpoint,
                "wal_bytes": wal_bytes,
            },
            "grant_chain_ok": true,
            "outbox": outbox,
        });
        for slug in &slugs {
            match self.verify_grants(slug, None)? {
                Ok(_) => {}
                Err(broken) => {
                    result["grant_chain_ok"] = json!(false);
                    result["first_broken_grant_key"] = json!(broken);
                    result["first_broken_project"] = json!(slug);
                    break;
                }
            }
        }
        Ok(result)
    }
}

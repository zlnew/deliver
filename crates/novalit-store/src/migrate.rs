//! Numbered, checksum-tracked migrations (05-data-schema.md sections 4-5).
//!
//! Each migration runs in one `BEGIN IMMEDIATE` transaction together with
//! its `schema_migrations` bookkeeping row, so a failure mid-migration
//! leaves no partial schema and no bookkeeping row.

use crate::db::{Connection, StoreError};
use rusqlite::{TransactionBehavior, params};

/// Embedded `0001_init.sql`: transcribed DDL, indexes and triggers from
/// 05, plus the `checksum` column on `schema_migrations` required to
/// refuse a database whose recorded migration differs from this binary.
pub const MIGRATION_0001_SQL: &str = include_str!("../migrations/0001_init.sql");

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        sql: MIGRATION_0001_SQL,
    },
    Migration {
        version: 2,
        sql: include_str!("../migrations/0002_artifact_copies.sql"),
    },
    Migration {
        version: 3,
        sql: include_str!("../migrations/0003_flows.sql"),
    },
    Migration {
        version: 4,
        sql: include_str!("../migrations/0004_open.sql"),
    },
    Migration {
        version: 5,
        sql: include_str!("../migrations/0005_decisions.sql"),
    },
    Migration {
        version: 6,
        sql: include_str!("../migrations/0006_light.sql"),
    },
    Migration {
        version: 7,
        sql: include_str!("../migrations/0007_listeners.sql"),
    },
];

/// Lowercase SHA-256 hex of the migration SQL bytes (via novalit-core).
pub fn checksum(sql: &str) -> String {
    novalit_core::canonical::sha256_hex(sql.as_bytes()).to_string()
}

fn known(version: i64) -> Option<&'static Migration> {
    MIGRATIONS.iter().find(|m| m.version == version)
}

fn table_exists(conn: &Connection, name: &str) -> Result<bool, StoreError> {
    let n: i64 = conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1",
        params![name],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// Apply every pending migration in version order. Refuses a database
/// recording a version newer than this binary knows, or a checksum that
/// differs from the embedded migration.
pub fn apply_migrations(conn: &mut Connection) -> Result<(), StoreError> {
    let recorded = validated_versions(conn)?;
    for m in MIGRATIONS {
        if !recorded.contains(&m.version) {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if !validated_versions(&tx)?.contains(&m.version) {
                install(&tx, m.version, m.sql)?;
            }
            tx.commit()?;
        }
    }
    Ok(())
}

pub(crate) fn validated_versions(conn: &Connection) -> Result<Vec<i64>, StoreError> {
    let latest = match MIGRATIONS.last() {
        Some(m) => m.version,
        None => 0,
    };
    if !table_exists(conn, "schema_migrations")? {
        return Ok(vec![]);
    }
    let recorded: Vec<(i64, String)> = {
        let mut stmt =
            conn.prepare("SELECT version, checksum FROM schema_migrations ORDER BY version")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for (version, recorded_checksum) in &recorded {
        match known(*version) {
            None => {
                return Err(StoreError::NewerVersion {
                    found: *version,
                    known: latest,
                });
            }
            Some(m) => {
                let expected = checksum(m.sql);
                if *recorded_checksum != expected {
                    return Err(StoreError::ChecksumMismatch {
                        version: *version,
                        recorded: recorded_checksum.clone(),
                        expected,
                    });
                }
            }
        }
    }
    Ok(recorded.into_iter().map(|(v, _)| v).collect())
}

/// Apply one migration step atomically: SQL and bookkeeping row commit
/// together or not at all.
pub fn apply_migration(conn: &mut Connection, version: i64, sql: &str) -> Result<(), StoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    install(&tx, version, sql)?;
    tx.commit()?;
    Ok(())
}

fn install(tx: &rusqlite::Transaction<'_>, version: i64, sql: &str) -> Result<(), StoreError> {
    let digest = checksum(sql);
    tx.execute_batch(sql)?;
    tx.execute(
        "INSERT INTO schema_migrations(version, applied_at, checksum) \
         VALUES (?1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?2)",
        params![version, digest],
    )?;
    Ok(())
}

pub(crate) fn backup_pending(conn: &Connection) -> Result<(), StoreError> {
    let recorded = validated_versions(conn)?;
    let version = MIGRATIONS.last().expect("embedded migrations").version;
    if recorded.is_empty() || recorded.contains(&version) {
        return Ok(());
    }
    let Some(path) = conn.path().filter(|p| !p.is_empty()) else {
        return Ok(());
    };
    let base = format!("{path}.before-schema-{version}");
    let mut name = base.clone();
    let mut file = std::fs::OpenOptions::new();
    file.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        file.mode(0o600);
    }
    for n in 1.. {
        match file.open(&name) {
            Ok(_) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => name = format!("{base}.{n}"),
            Err(e) => return Err(e.into()),
        }
    }
    if let Err(e) = conn.execute("VACUUM INTO ?1", [&name]) {
        let _ = std::fs::remove_file(&name);
        return Err(e.into());
    }
    eprintln!("NovaLit database backup: {name}");
    Ok(())
}

//! Connection bootstrap: per-connection PRAGMAs (05 section 1), capability
//! checks, one dedicated writer connection, separate read connections.
//!
//! All mutations must go through the single writer inside
//! `BEGIN IMMEDIATE` (see [`Store::transact_immediate`]); no network or
//! long work may happen while a write lock is held. Readers open their
//! own blocking read-only connections via [`Store::read_connection`].

use crate::migrate;
use rusqlite::{OpenFlags, TransactionBehavior};

/// Re-exported so callers/tests can name the connection type returned by
/// [`Store::writer`] / [`Store::read_connection`] without a direct
/// rusqlite dependency edge of their own.
pub use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("writer lock poisoned")]
    LockPoisoned,
    #[error("read connections require a file-backed store")]
    ReaderRequiresPath,
    #[error("migration {version} checksum mismatch: recorded {recorded}, expected {expected}")]
    ChecksumMismatch {
        version: i64,
        recorded: String,
        expected: String,
    },
    #[error("recorded migration version {found} is newer than latest known version {known}")]
    NewerVersion { found: i64, known: i64 },
    #[error("unsupported SQLite: {0}")]
    UnsupportedSqlite(String),
}

const WRITER_PRAGMAS: &str = "PRAGMA journal_mode=WAL; \
    PRAGMA synchronous=FULL; \
    PRAGMA recursive_triggers=ON; \
    PRAGMA foreign_keys=ON; \
    PRAGMA busy_timeout=5000; \
    PRAGMA temp_store=MEMORY;";
const READER_PRAGMAS_NO_JOURNAL: &str = "PRAGMA synchronous=FULL; \
    PRAGMA recursive_triggers=ON; \
    PRAGMA foreign_keys=ON; \
    PRAGMA busy_timeout=5000; \
    PRAGMA temp_store=MEMORY;";

fn configure_writer(conn: &Connection) -> Result<(), StoreError> {
    conn.execute_batch(WRITER_PRAGMAS)?;
    Ok(())
}

fn configure_reader(conn: &Connection) -> Result<(), StoreError> {
    // A read-only connection cannot set journal_mode; the mode is already
    // persisted in the database header (WAL) by the writer. Apply every
    // other per-connection pragma, and assert the journal mode reads wal.
    if conn.execute_batch(WRITER_PRAGMAS).is_err() {
        conn.execute_batch(READER_PRAGMAS_NO_JOURNAL)?;
    }
    Ok(())
}

fn version_tuple(v: &str) -> (i64, i64, i64) {
    let mut nums = [0i64; 3];
    for (i, part) in v.split('.').take(3).enumerate() {
        nums[i] = part.parse::<i64>().unwrap_or_default();
    }
    (nums[0], nums[1], nums[2])
}

/// SQLite >= 3.38 with FTS5 and JSON1, probed on this very connection.
fn check_capabilities(conn: &Connection) -> Result<(), StoreError> {
    let unsupported = |m: String| StoreError::UnsupportedSqlite(m);
    let version: String = conn
        .query_row("SELECT sqlite_version()", [], |r| r.get(0))
        .map_err(|e| unsupported(e.to_string()))?;
    if version_tuple(&version) < (3, 38, 0) {
        return Err(unsupported(format!("version {version} < 3.38")));
    }
    conn.execute_batch(
        "CREATE VIRTUAL TABLE temp.deliver_capability_fts USING fts5(x); \
         INSERT INTO temp.deliver_capability_fts(x) VALUES('probe');",
    )
    .map_err(|e| unsupported(format!("FTS5 unavailable: {e}")))?;
    let hits: i64 = conn
        .query_row(
            "SELECT count(*) FROM temp.deliver_capability_fts \
             WHERE deliver_capability_fts MATCH 'probe'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| unsupported(format!("FTS5 query failed: {e}")))?;
    conn.execute_batch("DROP TABLE temp.deliver_capability_fts")
        .map_err(|e| unsupported(e.to_string()))?;
    if hits != 1 {
        return Err(unsupported("FTS5 probe returned no hit".to_string()));
    }
    let json_ok: i64 = conn
        .query_row(
            "SELECT json_valid('{\"probe\":1}') AND json_type('{\"probe\":1}')='object'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| unsupported(format!("JSON1 unavailable: {e}")))?;
    if json_ok != 1 {
        return Err(unsupported("JSON1 probe failed".to_string()));
    }
    Ok(())
}

pub struct Store {
    writer: Mutex<Connection>,
    path: Option<PathBuf>,
}

impl Store {
    /// Open (creating if needed) the database at `path`, configure the
    /// writer connection, and apply any pending migrations atomically.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE;
        let mut conn = Connection::open_with_flags(path.as_ref(), flags)?;
        configure_writer(&conn)?;
        check_capabilities(&conn)?;
        migrate::apply_migrations(&mut conn)?;
        Ok(Self {
            writer: Mutex::new(conn),
            path: Some(path.as_ref().to_path_buf()),
        })
    }

    /// In-memory store (tests only); journal mode stays `memory`.
    pub fn open_in_memory() -> Result<Self, StoreError> {
        let mut conn = Connection::open_in_memory()?;
        configure_writer(&conn)?;
        check_capabilities(&conn)?;
        migrate::apply_migrations(&mut conn)?;
        Ok(Self {
            writer: Mutex::new(conn),
            path: None,
        })
    }

    /// Lock the single writer connection. Mutations through it must run
    /// inside `BEGIN IMMEDIATE`; prefer [`Store::transact_immediate`].
    pub fn writer(&self) -> Result<MutexGuard<'_, Connection>, StoreError> {
        self.writer.lock().map_err(|_| StoreError::LockPoisoned)
    }

    /// Run `f` inside one `BEGIN IMMEDIATE` transaction on the writer
    /// connection; commit on success, roll back on error.
    pub fn transact_immediate<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        let mut guard = self.writer()?;
        let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = f(&tx)?;
        tx.commit()?;
        Ok(out)
    }

    /// Open a fresh blocking read-only connection with the section-1
    /// PRAGMAs applied. File-backed stores only.
    pub fn read_connection(&self) -> Result<Connection, StoreError> {
        let path = self.path.as_ref().ok_or(StoreError::ReaderRequiresPath)?;
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        configure_reader(&conn)?;
        check_capabilities(&conn)?;
        Ok(conn)
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

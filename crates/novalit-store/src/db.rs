//! Connection bootstrap: per-connection PRAGMAs (05 section 1), capability
//! checks, one dedicated writer connection, separate read connections.
//!
//! All mutations must go through the single writer inside
//! `BEGIN IMMEDIATE` (see [`Store::write`]); no network or
//! long work may happen while a write lock is held. Readers open their
//! own blocking read-only connections via [`Store::read_connection`].

use crate::migrate;
use rusqlite::{OpenFlags, TransactionBehavior};

/// Re-exported so callers/tests can name the connection type returned by
/// [`Store::into_connection`] / [`Store::read_connection`] without a direct
/// rusqlite dependency edge of their own.
pub use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, TryLockError};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("sqlite: {0}")]
    Sqlite(#[source] rusqlite::Error),
    #[error("cannot prepare database path")]
    DatabasePath(#[from] std::io::Error),
    #[error("writer busy")]
    Busy,
    #[error("VALIDATION_ERROR")]
    Validation,
    #[error("CONFIRM_REQUIRED")]
    ConfirmRequired,
    #[error("NOT_FOUND")]
    NotFound,
    #[error("INVALID_TRANSITION")]
    InvalidTransition,
    #[error("Answer the open question first.")]
    OpenQuestion,
    #[error("Only approval is missing. Approve it instead.")]
    ApproveInstead,
    #[error("This draft was replaced. Read revision {0}.")]
    ReplacedDraft(i64),
    #[error("ARTIFACT_HASH_MISMATCH")]
    ArtifactHashMismatch,
    #[error("ARTIFACT_HASH_MISMATCH")]
    CopyMismatch {
        field: &'static str,
        expected: String,
        received: String,
    },
    #[error("VALIDATION_ERROR")]
    InvalidCopy,
    #[error("{0}")]
    InvalidLight(&'static str),
    #[error("{}", novalit_core::light::DAMAGED)]
    DamagedLight,
    #[error("CONFLICT")]
    Conflict,
    #[error("project archived")]
    Archived,
    #[error("IDEMPOTENCY_CONFLICT")]
    IdempotencyConflict,
    #[error("SPEC_NOT_APPROVED")]
    SpecNotApproved,
    #[error("invalid stored value")]
    InvalidData,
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

impl From<rusqlite::Error> for StoreError {
    fn from(err: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode::{DatabaseBusy, DatabaseLocked};
        match err.sqlite_error_code() {
            Some(DatabaseBusy | DatabaseLocked) => Self::Busy,
            _ => Self::Sqlite(err),
        }
    }
}

const WRITER_PRAGMAS: &str = "PRAGMA synchronous=FULL; \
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
    // Concurrent first opens can both hold a shared lock while switching
    // to WAL. SQLite returns BUSY immediately rather than deadlocking on
    // that upgrade. A late retry could then wait rusqlite's default 5s
    // again (9.72s measured with an exclusive lock at 4.7s). Let only this
    // loop wait; WRITER_PRAGMAS restores the 5s timeout after WAL setup.
    conn.busy_timeout(std::time::Duration::ZERO)?;
    let start = std::time::Instant::now();
    loop {
        match conn.execute_batch("PRAGMA journal_mode=WAL") {
            Err(e)
                if e.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy)
                    && start.elapsed() < std::time::Duration::from_secs(5) =>
            {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            result => break result?,
        }
    }
    conn.execute_batch(WRITER_PRAGMAS)?;
    Ok(())
}

fn configure_reader(conn: &Connection) -> Result<(), StoreError> {
    // A read-only connection cannot set journal_mode; the mode is already
    // persisted in the database header (WAL) by the writer. Apply every
    // other per-connection pragma, and assert the journal mode reads wal.
    conn.execute_batch(READER_PRAGMAS_NO_JOURNAL)?;
    let mode: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
    if mode != "wal" {
        return Err(StoreError::UnsupportedSqlite(format!(
            "expected WAL, got {mode}"
        )));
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
        "CREATE VIRTUAL TABLE temp.novalit_capability_fts USING fts5(x); \
         INSERT INTO temp.novalit_capability_fts(x) VALUES('probe');",
    )
    .map_err(|e| unsupported(format!("FTS5 unavailable: {e}")))?;
    let hits: i64 = conn
        .query_row(
            "SELECT count(*) FROM temp.novalit_capability_fts \
             WHERE novalit_capability_fts MATCH 'probe'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| unsupported(format!("FTS5 query failed: {e}")))?;
    conn.execute_batch("DROP TABLE temp.novalit_capability_fts")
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
    pub(crate) clock: Box<dyn Fn() -> time::OffsetDateTime + Send + Sync>,
    writer: Mutex<Connection>,
    path: Option<PathBuf>,
}

fn private_file(path: &Path) -> Result<std::fs::OpenOptions, StoreError> {
    let mut dirs = std::fs::DirBuilder::new();
    let mut file = std::fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        dirs.mode(0o700);
        file.mode(0o600);
    }
    if let Some(parent) = path.parent() {
        dirs.recursive(true).create(parent)?;
    }
    Ok(file)
}

impl Store {
    /// Take a consistent SQLite snapshot without opening the source for writes.
    pub fn copy_database(source: &Path, destination: &Path) -> Result<(), StoreError> {
        let conn = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        if migrate::validated_versions(&conn)?.is_empty() {
            return Err(StoreError::InvalidData);
        }
        let name = destination.to_str().ok_or(StoreError::Validation)?;
        private_file(destination)?
            .write(true)
            .create_new(true)
            .open(destination)?;
        if let Err(error) = conn.execute("VACUUM INTO ?1", [name]) {
            let _ = std::fs::remove_file(destination);
            return Err(error.into());
        }
        Ok(())
    }

    /// Open (creating if needed) the database at `path`, configure the
    /// writer connection, and apply any pending migrations atomically.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let path = path.as_ref();
        let mut file = private_file(path)?;
        // Never chmod an existing file, even if another opener won the race.
        match file.write(true).create_new(true).open(path) {
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.into()),
        }
        let mut conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        migrate::backup_pending(&conn)?;
        configure_writer(&conn)?;
        check_capabilities(&conn)?;
        migrate::apply_migrations(&mut conn)?;
        Ok(Self {
            writer: Mutex::new(conn),
            clock: Box::new(time::OffsetDateTime::now_utc),
            path: Some(path.to_path_buf()),
        })
    }

    /// In-memory store (tests only); journal mode stays `memory`.
    pub fn open_in_memory() -> Result<Self, StoreError> {
        let mut conn = Connection::open_in_memory()?;
        migrate::backup_pending(&conn)?;
        configure_writer(&conn)?;
        check_capabilities(&conn)?;
        migrate::apply_migrations(&mut conn)?;
        Ok(Self {
            writer: Mutex::new(conn),
            clock: Box::new(time::OffsetDateTime::now_utc),
            path: None,
        })
    }

    /// Consumes the store for offline schema diagnostics. Never lends a
    /// live writer to callers that could re-enter it.
    pub fn into_connection(self) -> Result<Connection, StoreError> {
        self.writer
            .into_inner()
            .map_err(|_| StoreError::LockPoisoned)
    }

    // No unbounded queue: recursive entry or a concurrent caller fails fast.
    fn writer(&self) -> Result<MutexGuard<'_, Connection>, StoreError> {
        self.writer.try_lock().map_err(|err| match err {
            TryLockError::WouldBlock => StoreError::Busy,
            TryLockError::Poisoned(_) => StoreError::LockPoisoned,
        })
    }

    /// Run `f` inside one `BEGIN IMMEDIATE` transaction on the writer
    /// connection; commit on success, roll back on error.
    pub(crate) fn transact_immediate<T>(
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

    /// Supply the UTC clock used inside write transactions.
    pub fn with_clock(
        mut self,
        clock: impl Fn() -> time::OffsetDateTime + Send + Sync + 'static,
    ) -> Self {
        self.clock = Box::new(clock);
        self
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

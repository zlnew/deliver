//! AC-DLV-019 with project isolation (001), audit order (020) and notification (021).
use novalit_core::types::ActorSource;
use novalit_store::{Audit, Request, Response, Store, StoreError};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    env, fs,
    process::{Child, Command},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use time::OffsetDateTime;

#[cfg(unix)]
#[test]
fn a3_private_database_creation() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let db = data.join("novalit.db");
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    drop(Store::open(&db).unwrap());
    assert_eq!(mode(&data), 0o700);
    assert_eq!(mode(&db), 0o600);
    fs::set_permissions(&db, fs::Permissions::from_mode(0o640)).unwrap();
    drop(Store::open(&db).unwrap());
    assert_eq!(mode(&db), 0o640);
}

#[test]
fn a3_wal_init_shares_one_busy_budget() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("busy.db");
    let lock = Connection::open(&path).unwrap();
    lock.execute_batch("CREATE TABLE probe(x); PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; INSERT INTO probe VALUES (1)")
        .unwrap();
    let start = Instant::now();
    let opener = thread::spawn(move || Store::open(path));
    // First force immediate upgrade conflicts. Switch to an exclusive lock
    // near the deadline so a late attempt invokes SQLite's busy handler.
    thread::sleep(Duration::from_millis(4700));
    // Exclusive locking mode retains the upgraded lock after commit.
    lock.execute_batch("COMMIT").unwrap();
    assert!(matches!(opener.join().unwrap(), Err(StoreError::Busy)));
    let elapsed = start.elapsed();
    assert!(
        elapsed < Duration::from_secs(7),
        "WAL init took {elapsed:?}"
    );
}

const CLI: Audit<'static> = Audit {
    actor: "alice",
    source: ActorSource::Cli,
    key: None,
};
fn request() -> Request<'static> {
    Request {
        slug: "one",
        method: "POST",
        route: "/api/v1/projects/{slug}/tasks/{task_key}/claim",
        path: json!({"slug":"one","task_key":"TASK-001"}),
        body: json!({"n":1}),
        audit: Audit {
            key: Some("a.Z_:-1"),
            ..CLI
        },
    }
}
fn mutate(db: &Store, r: Request<'_>) -> Result<Response, StoreError> {
    db.write(r, |w| {
        let key = w.allocate("TASK")?;
        w.event("task.created", &key, &json!({}))?;
        Ok(json!({"key":key}))
    })
}

fn scalar(c: &Connection, sql: &str) -> String {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}
fn state(c: &Connection) -> Value {
    serde_json::from_str(&scalar(
        c,
        "SELECT json_array(
    (SELECT sum(next_val) FROM project_counters),
    (SELECT count(*) FROM events),(SELECT count(*) FROM webhook_outbox),
    (SELECT count(*) FROM idempotency_keys))",
    ))
    .unwrap()
}

fn fixture() -> (tempfile::TempDir, Store, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    assert!(!path.exists());
    let db = Store::open(&path).unwrap();
    let c = Connection::open(path).unwrap();
    for slug in ["one", "two"] {
        db.create_project(CLI, slug, slug, None).unwrap();
    }
    (dir, db, c)
}

#[test]
fn ac_dlv_019_atomic_replay() {
    if let Ok(role) = env::var("NOVALIT_TEST_WRITER") {
        child(&role);
        return;
    }
    for test in [atomic as fn(), expiry, projects, processes] {
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            let result = std::panic::catch_unwind(test);
            tx.send(result).unwrap();
        });
        if let Err(e) = rx
            .recv_timeout(Duration::from_secs(25))
            .expect("writer watchdog")
        {
            std::panic::resume_unwind(e);
        }
        handle.join().unwrap();
    }
}

fn child(role: &str) {
    assert!(matches!(role, "first" | "second" | "third" | "timeout"));
    assert!(
        env::current_dir()
            .unwrap()
            .starts_with(env::temp_dir().canonicalize().unwrap())
    );
    assert!(std::path::Path::new("test.db").is_file());
    let db = Store::open("test.db").unwrap();
    fs::write(role, "ready").unwrap();
    let start = Instant::now();
    let result = mutate(
        &db,
        Request {
            audit: CLI,
            ..request()
        },
    );
    if role == "timeout" {
        assert!(matches!(result, Err(StoreError::Busy)));
        assert!(start.elapsed() >= Duration::from_millis(4900));
    } else {
        result.unwrap();
    }
}

struct Worker(Child);
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn processes() {
    let (dir, _db, mut c) = fixture();
    for roles in [&["first", "second", "third"][..], &["timeout"][..]] {
        let lock = c
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut workers: Vec<_> = roles
            .iter()
            .map(|role| {
                Worker(
                    Command::new(env::current_exe().unwrap())
                        .env_clear()
                        .env("TMPDIR", env::temp_dir())
                        .env("NOVALIT_TEST_WRITER", role)
                        .current_dir(dir.path())
                        .args(["--exact", "ac_dlv_019_atomic_replay"])
                        .spawn()
                        .unwrap(),
                )
            })
            .collect();
        while !roles.iter().all(|r| dir.path().join(r).exists()) {
            assert!(Instant::now() < deadline, "child startup deadline");
            thread::sleep(Duration::from_millis(5));
        }
        thread::sleep(Duration::from_millis(150));
        assert!(
            workers
                .iter_mut()
                .all(|w| w.0.try_wait().unwrap().is_none())
        );
        let mut lock = Some(lock);
        if roles.len() > 1 {
            drop(lock.take());
        }
        for worker in &mut workers {
            loop {
                if let Some(status) = worker.0.try_wait().unwrap() {
                    assert!(status.success());
                    break;
                }
                assert!(Instant::now() < deadline, "child deadline");
                thread::sleep(Duration::from_millis(10));
            }
        }
        drop(lock);
        assert_eq!(state(&c), json!([4, 5, 0, 0]));
        assert_eq!(
            scalar(
                &c,
                "SELECT group_concat(entity_key ORDER BY id) FROM events WHERE type='task.created'"
            ),
            "TASK-001,TASK-002,TASK-003"
        );
    }
}

fn atomic() {
    let (_dir, db, c) = fixture();
    c.execute_batch("INSERT INTO webhooks
    SELECT slug||k,id,k,'https://example.invalid',filter,'env:DUMMY',enabled,created_at
    FROM projects CROSS JOIN (
        SELECT 'WH-001' k,'[\"*\"]' filter,1 enabled UNION ALL
        SELECT 'WH-002','[\"task.created\"]',1 UNION ALL
        SELECT 'WH-003','[\"task.ready\"]',1 UNION ALL
        SELECT 'WH-004','[\"*\"]',0
    );
    INSERT INTO events SELECT '70000000000000000000000000',id,'project.created',slug,'alice','cli','{}',created_at FROM projects WHERE slug='two'").unwrap();
    let err = db.write(request(), |w| {
        assert!(matches!(mutate(&db, request()), Err(StoreError::Busy)));
        assert_eq!(w.allocate("TASK")?, "TASK-001");
        w.event("task.created", "TASK-001", &json!({}))?;
        Err(StoreError::Conflict)
    });
    assert!(matches!(err, Err(StoreError::Conflict)));
    assert_eq!(state(&c), json!([null, 3, 0, 0]));
    let first = mutate(&db, request()).unwrap();
    assert_eq!(first.status, 200);
    assert!(!first.replayed);
    assert_eq!(
        first.body,
        json!({"ok":true,"data":{"key":"TASK-001"},"meta":{"project":"one","next_cursor":null}})
    );
    let replay = mutate(&Store::open(db.path().unwrap()).unwrap(), request()).unwrap();
    assert!(replay.replayed);
    assert_eq!((replay.status, replay.body), (first.status, first.body));
    assert_eq!(
        scalar(&c, "SELECT request_hash FROM idempotency_keys"),
        "cb4ec5c1a65952711ec7c548d6ac23e0d6accda0e5cd020632dfa11c4dd2d673"
    );
    assert_eq!(
        scalar(&c, "SELECT max(id) FROM events"),
        "70000000000000000000000001"
    );
    assert_eq!(
        scalar(
            &c,
            "SELECT group_concat(webhook_id ORDER BY webhook_id) FROM webhook_outbox WHERE status='PENDING' AND attempts=0 AND event_id='70000000000000000000000001'"
        ),
        "oneWH-001,oneWH-002"
    );
    for i in 0..4 {
        let mut r = request();
        match i {
            0 => r.audit.actor = "bob",
            1 => r.audit.source = ActorSource::Web,
            2 => r.path["task_key"] = json!("TASK-002"),
            _ => r.body = json!({"n":2}),
        }
        assert!(matches!(
            mutate(&db, r),
            Err(StoreError::IdempotencyConflict)
        ));
    }
    for invalid in ["", "bad/key", "é", &"a".repeat(129)] {
        let mut r = request();
        r.audit.key = Some(invalid);
        assert!(matches!(mutate(&db, r), Err(StoreError::Validation)));
    }
    assert_eq!(state(&c), json!([2, 4, 2, 1]));
    let mut r = request();
    r.slug = "two";
    r.path["slug"] = json!("two");
    assert_eq!(mutate(&db, r).unwrap().body["data"]["key"], "TASK-001");
    assert!(
        !mutate(
            &db,
            Request {
                method: "PUT",
                ..request()
            }
        )
        .unwrap()
        .replayed
    );
    assert!(
        !mutate(
            &db,
            Request {
                route: "/another",
                ..request()
            }
        )
        .unwrap()
        .replayed
    );
    assert_eq!(state(&c), json!([6, 7, 8, 4]));
}

fn expiry() {
    let (_dir, db, c) = fixture();
    let epoch = OffsetDateTime::UNIX_EPOCH + time::Duration::days(20000);
    let db = db.with_clock(move || epoch);
    mutate(&db, request()).unwrap();
    assert_eq!(
        scalar(&c, "SELECT expires_at FROM idempotency_keys"),
        "2024-10-05T00:00:00.000Z"
    );
    let end = epoch + time::Duration::days(1);
    let db = db.with_clock(move || end - time::Duration::milliseconds(1));
    assert!(mutate(&db, request()).unwrap().replayed);
    c.execute_batch("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<105)
    INSERT INTO idempotency_keys SELECT scope,x,request_hash,status_code,response_json,created_at,expires_at FROM n,idempotency_keys").unwrap();
    let db = db.with_clock(move || end);
    let fresh = mutate(&db, request()).unwrap();
    assert!(!fresh.replayed);
    assert_eq!(fresh.body["data"]["key"], "TASK-002");
    assert_eq!(state(&c), json!([3, 4, 0, 6]));
    let db = db.with_clock(move || epoch);
    let last = scalar(&c, "SELECT max(id) FROM events");
    mutate(
        &db,
        Request {
            audit: CLI,
            ..request()
        },
    )
    .unwrap();
    assert!(scalar(&c, "SELECT max(id) FROM events") > last);
}

fn projects() {
    let (_dir, db, c) = fixture();
    let audit = Audit {
        key: Some("project"),
        ..CLI
    };
    assert!(matches!(
        db.create_project(audit, "one", "dup", None),
        Err(StoreError::Conflict)
    ));
    assert!(
        !db.create_project(audit, "three", "third", None)
            .unwrap()
            .replayed
    );
    assert!(
        db.create_project(audit, "three", "third", None)
            .unwrap()
            .replayed
    );
    assert!(matches!(
        db.create_project(audit, "four", "fourth", None),
        Err(StoreError::IdempotencyConflict)
    ));
    // Deleting a draft (fixture SQL) never unwinds the committed counter.
    let spec = || {
        db.write(
            Request {
                audit: CLI,
                ..request()
            },
            |w| Ok(json!(w.allocate("SPEC")?)),
        )
        .unwrap()
        .body
    };
    assert_eq!(spec()["data"], "SPEC-001");
    c.execute_batch("INSERT INTO specs SELECT 'old',id,'SPEC-001',slug,created_at FROM projects WHERE slug='one';
    DELETE FROM specs WHERE id='old'").unwrap();
    assert_eq!(spec()["data"], "SPEC-002");
    c.execute_batch("INSERT INTO specs SELECT slug,id,'SPEC-002',slug,created_at FROM projects;
    INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at)
    SELECT slug,id,slug,1,'APPROVED','x','h','a',created_at FROM projects;
    INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,created_at,updated_at)
    SELECT slug,id,'TASK-001',slug,slug,slug,'low','READY',created_at,created_at FROM projects;
    INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,created_at)
    SELECT slug,id,'ATN-001',CASE slug WHEN 'one' THEN 'one' ELSE 'three' END,'[{}]','OPEN',created_at FROM projects WHERE slug IN ('one','two')").unwrap();
    let one = db.show_project("one").unwrap();
    assert_eq!(one["stats"]["by_state"]["OPEN"], 1);
    assert_eq!(one["stats"]["open_attention"], 1);
    assert_eq!(
        db.show_project("two").unwrap()["stats"]["open_attention"],
        0
    );
    assert_eq!(
        db.list_projects(None, 200, None).unwrap()["data"]["projects"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(matches!(
        db.archive_project(audit, "one", false),
        Err(StoreError::ConfirmRequired)
    ));
    db.archive_project(audit, "one", true).unwrap();
    assert!(db.archive_project(audit, "one", true).unwrap().replayed);
    assert!(matches!(mutate(&db, request()), Err(StoreError::Archived)));
    assert!(!db.show_project("one").unwrap()["archived_at"].is_null());
    assert_eq!(
        db.list_projects(Some("one"), 1, None).unwrap()["data"]["projects"],
        json!([])
    );
    let page = db.list_projects(None, 1, None).unwrap();
    let cursor = page["meta"]["next_cursor"].as_str().unwrap();
    let next = db.list_projects(None, 1, Some(cursor)).unwrap();
    assert_ne!(page["data"], next["data"]);
    assert!(next["meta"]["next_cursor"].is_null());
    assert!(matches!(
        db.list_projects(Some("two"), 1, Some(cursor)),
        Err(StoreError::Validation)
    ));
}

#[test]
fn ac_dlv_021_lease_race() {
    if let Ok(role) = env::var("NOVALIT_TEST_DRAIN") {
        assert!(matches!(role.as_str(), "left" | "right"));
        assert!(
            env::current_dir()
                .unwrap()
                .starts_with(env::temp_dir().canonicalize().unwrap())
        );
        assert!(std::path::Path::new("test.db").is_file());
        let db = at(Store::open("test.db").unwrap(), 60);
        fs::write(&role, "ready").unwrap();
        let claim = db.claim_delivery("one").unwrap().unwrap();
        fs::write(format!("{role}.id"), claim.id).unwrap();
        return;
    }
    for step in [offline as fn(), registration, retries, expiry_race, disable] {
        let (tx, rx) = mpsc::channel();
        let guard = thread::spawn(move || tx.send(std::panic::catch_unwind(step)).unwrap());
        if let Err(e) = rx
            .recv_timeout(Duration::from_secs(20))
            .expect("delivery watchdog")
        {
            std::panic::resume_unwind(e);
        }
        guard.join().unwrap();
    }
}

fn offline() {
    let (_dir, db, c) = fixture();
    let db = db.with_clock(|| OffsetDateTime::UNIX_EPOCH);
    db.add_webhook(CLI, "two", DEST, &["project.archived"], "env:DUMMY")
        .unwrap();
    db.archive_project(CLI, "two", true).unwrap();
    let claim = db.claim_delivery("two").unwrap().unwrap();
    assert_eq!(claim.event["type"], "project.archived");
    db.complete_delivery("two", &claim.id, &claim.lease_token, true)
        .unwrap();
    assert!(matches!(
        db.flush_webhooks(CLI, "two", false),
        Err(StoreError::Archived)
    ));
    c.execute_batch(
        "INSERT INTO webhooks
        SELECT 'hook',id,'WH-001','https://example.invalid','[\"*\"]','env:DUMMY',1,created_at
        FROM projects WHERE slug='one'",
    )
    .unwrap();
    mutate(&db, request()).unwrap();
    assert_eq!(
        scalar(
            &c,
            "SELECT substr(id,1,10) FROM webhook_outbox WHERE status='PENDING'"
        ),
        "0000000000"
    );
}

fn at(db: Store, seconds: i64) -> Store {
    db.with_clock(move || OffsetDateTime::from_unix_timestamp(seconds).unwrap())
}

const DEST: &str = "https://example.invalid:8443/events";
fn hook(db: &Store) {
    db.add_webhook(CLI, "one", DEST, &["task.created"], "env:DUMMY")
        .unwrap();
}
fn enqueue(db: &Store) {
    mutate(
        db,
        Request {
            audit: CLI,
            ..request()
        },
    )
    .unwrap();
}

fn registration() {
    let (_dir, db, c) = fixture();
    let db = at(db, 1);
    let before = state(&c);
    let reject = |url: &str, events: &[&str], secret: &str| {
        assert!(matches!(
            db.add_webhook(CLI, "one", url, events, secret),
            Err(StoreError::Validation)
        ));
    };
    for url in [
        "http://a",
        "ftp://a",
        "https:///a",
        "https://:443",
        "https://u:p@host",
        "https://@a",
        "https://a\\@b",
        "https://a:65536",
        "https://a\nb",
        "https://a?token=bad",
    ] {
        reject(url, &["*"], "env:DUMMY");
    }
    for secret in [
        "literal",
        "ENV:ABC",
        "env:",
        "env:2BAD",
        "env:BAD-KEY",
        "env:X=bad",
        "env:A\n",
    ] {
        reject(DEST, &["*"], secret);
    }
    for events in [
        &[][..],
        &["task.unknown"],
        &["*", "task.created"],
        &["task.created", "task.created"],
    ] {
        reject(DEST, events, "env:DUMMY");
    }
    assert_eq!(state(&c), before);
    hook(&db);
    let db = at(db, 0);
    let audit = Audit {
        key: Some("add"),
        ..CLI
    };
    let add = || {
        db.add_webhook(audit, "one", "https://[::1]:443/", &["*"], "env:_Hook1")
            .unwrap()
    };
    assert_eq!(add().body["data"]["wh_key"], "WH-002");
    assert!(add().replayed);
    let page = db.list_webhooks("one", 1, None).unwrap();
    assert_eq!(page["data"]["webhooks"][0]["wh_key"], "WH-001");
    let token = page["meta"]["next_cursor"].as_str().unwrap();
    let next = db.list_webhooks("one", 1, Some(token)).unwrap();
    assert_eq!(next["data"]["webhooks"][0]["secret_ref"], "env:_Hook1");
    assert!(matches!(
        db.list_webhooks("two", 1, Some(token)),
        Err(StoreError::Validation)
    ));
    enqueue(&db);
    let pending = db.list_outbox("one", Some("PENDING"), 1, None).unwrap();
    assert_eq!(pending["data"]["outbox"][0]["wh_key"], "WH-002");
    let token = pending["meta"]["next_cursor"].as_str().unwrap();
    assert!(matches!(
        db.list_outbox("one", Some("SENT"), 1, Some(token)),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        db.list_outbox("one", Some("bogus"), 1, None),
        Err(StoreError::Validation)
    ));
    let next = db
        .list_outbox("one", Some("PENDING"), 2, Some(token))
        .unwrap();
    assert_eq!(next["data"]["outbox"].as_array().unwrap().len(), 2);
    assert!(next["meta"]["next_cursor"].is_null());
    assert!(db.claim_delivery("two").unwrap().is_none());
    let claim = db.claim_delivery("one").unwrap().unwrap();
    assert_eq!(claim.id, pending["data"]["outbox"][0]["id"]);
    assert_eq!(claim.event["type"], "webhook.added");
    assert_eq!(claim.event["entity_key"], "WH-002");
    assert_eq!(claim.secret_ref, "env:_Hook1");
    assert!(
        !db.list_outbox("one", None, 10, None)
            .unwrap()
            .to_string()
            .contains(&claim.lease_token)
    );
    assert!(matches!(
        db.complete_delivery("two", &claim.id, &claim.lease_token, true),
        Err(StoreError::Conflict)
    ));
    db.complete_delivery("one", &claim.id, &claim.lease_token, true)
        .unwrap();
    assert_eq!(
        scalar(&c, "SELECT sent_at FROM webhook_outbox WHERE status='SENT'"),
        "1970-01-01T00:00:00.000Z"
    );
}

fn retries() {
    let (_dir, db, c) = fixture();
    let mut db = at(db, 0);
    hook(&db);
    enqueue(&db);
    for (now, due) in [
        (0, "00:00:05"),
        (5, "00:00:35"),
        (35, "00:02:35"),
        (155, "00:12:35"),
        (755, "01:12:35"),
    ] {
        db = at(db, now);
        let claim = db.claim_delivery("one").unwrap().unwrap();
        assert_eq!(claim.url, DEST);
        db.complete_delivery("one", &claim.id, &claim.lease_token, false)
            .unwrap();
        assert_eq!(
            scalar(
                &c,
                "SELECT next_attempt_at FROM webhook_outbox WHERE status='PENDING' AND lease_token IS NULL AND lease_until IS NULL"
            ),
            format!("1970-01-01T{due}.000Z")
        );
        assert!(db.claim_delivery("one").unwrap().is_none());
    }
    db = at(db, 4355);
    let claim = db.claim_delivery("one").unwrap().unwrap();
    db.complete_delivery("one", &claim.id, &claim.lease_token, false)
        .unwrap();
    assert_eq!(
        scalar(&c, "SELECT status FROM webhook_outbox WHERE attempts=6"),
        "DEAD"
    );
    assert_eq!(
        db.flush_webhooks(CLI, "one", false).unwrap().body["data"],
        json!({"queued":0})
    );
    assert_eq!(
        db.flush_webhooks(CLI, "one", true).unwrap().body["data"],
        json!({"queued":1})
    );
    assert_eq!(
        scalar(&c, "SELECT status FROM webhook_outbox WHERE attempts=0"),
        "PENDING"
    );
    let claim = db.claim_delivery("one").unwrap().unwrap();
    db.complete_delivery("one", &claim.id, &claim.lease_token, false)
        .unwrap();
    assert_eq!(
        db.flush_webhooks(CLI, "one", false).unwrap().body["data"],
        json!({"queued":1})
    );
    assert_eq!(db.claim_delivery("one").unwrap().unwrap().attempts, 2);
}

fn expiry_race() {
    let (dir, db, mut c) = fixture();
    let mut db = at(db, 0);
    hook(&db);
    enqueue(&db);
    enqueue(&db);
    let first = db.claim_delivery("one").unwrap().unwrap();
    assert_eq!(first.event["entity_key"], "TASK-001");
    assert_eq!(
        scalar(
            &c,
            "SELECT lease_until FROM webhook_outbox WHERE status='DELIVERING'"
        ),
        "1970-01-01T00:01:00.000Z"
    );
    db = at(db, 60);
    assert!(matches!(
        db.complete_delivery("one", &first.id, &first.lease_token, true),
        Err(StoreError::Conflict)
    ));
    let lock = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let roles = ["left", "right"];
    let mut workers = roles.map(|role| {
        Worker(
            Command::new(env::current_exe().unwrap())
                .env_clear()
                .env("TMPDIR", env::temp_dir())
                .env("NOVALIT_TEST_DRAIN", role)
                .current_dir(dir.path())
                .args(["--exact", "ac_dlv_021_lease_race"])
                .spawn()
                .unwrap(),
        )
    });
    while !roles.iter().all(|role| dir.path().join(role).exists()) {
        assert!(Instant::now() < deadline, "startup timeout");
        thread::sleep(Duration::from_millis(5));
    }
    drop(lock);
    for worker in &mut workers {
        loop {
            if let Some(status) = worker.0.try_wait().unwrap() {
                assert!(status.success());
                break;
            }
            assert!(Instant::now() < deadline, "claim timeout");
            thread::sleep(Duration::from_millis(5));
        }
    }
    let ids = roles.map(|r| fs::read_to_string(dir.path().join(format!("{r}.id"))).unwrap());
    assert_ne!(ids[0], ids[1]);
    assert!(ids.contains(&first.id));
    assert!(db.claim_delivery("one").unwrap().is_none());
    let token = scalar(
        &c,
        "SELECT lease_token FROM webhook_outbox WHERE attempts=2",
    );
    assert_ne!(first.lease_token, token);
    assert!(matches!(
        db.complete_delivery("one", &first.id, &first.lease_token, true),
        Err(StoreError::Conflict)
    ));
    assert_eq!(
        scalar(
            &c,
            "SELECT lease_token FROM webhook_outbox WHERE attempts=2"
        ),
        token
    );
    let other = scalar(
        &c,
        "SELECT lease_token FROM webhook_outbox WHERE attempts=1",
    );
    db.complete_delivery(
        "one",
        ids.iter().find(|id| **id != first.id).unwrap(),
        &other,
        true,
    )
    .unwrap();
    for now in [120, 180, 240, 300] {
        db = at(db, now);
        assert_eq!(db.claim_delivery("one").unwrap().unwrap().id, first.id);
    }
    assert!(at(db, 360).claim_delivery("one").unwrap().is_none());
    assert_eq!(
        scalar(&c, "SELECT status FROM webhook_outbox WHERE attempts=6"),
        "DEAD"
    );
}

fn disable() {
    let (_dir, db, c) = fixture();
    let db = at(db, 0);
    hook(&db);
    for _ in 0..3 {
        enqueue(&db);
    }
    let claim = db.claim_delivery("one").unwrap().unwrap();
    db.claim_delivery("one").unwrap().unwrap();
    assert!(matches!(
        db.remove_webhook(CLI, "one", "WH-001", false),
        Err(StoreError::ConfirmRequired)
    ));
    assert!(matches!(
        db.remove_webhook(CLI, "two", "WH-001", true),
        Err(StoreError::NotFound)
    ));
    assert_eq!(
        db.remove_webhook(CLI, "one", "WH-001", true).unwrap().body["data"]["enabled"],
        false
    );
    assert_eq!(
        scalar(&c, "SELECT status FROM webhook_outbox WHERE attempts=0"),
        "DEAD"
    );
    db.complete_delivery("one", &claim.id, &claim.lease_token, false)
        .unwrap();
    enqueue(&db);
    let db = at(db, 60);
    assert!(db.claim_delivery("one").unwrap().is_none());
    assert_eq!(
        db.flush_webhooks(CLI, "one", true).unwrap().body["data"],
        json!({"queued":0})
    );
    assert_eq!(
        scalar(&c, "SELECT group_concat(status) FROM webhook_outbox"),
        "DEAD,DEAD,DEAD"
    );
    assert_eq!(
        scalar(
            &c,
            "SELECT group_concat(type ORDER BY id) FROM events WHERE type LIKE 'webhook.%'"
        ),
        "webhook.added,webhook.removed,webhook.flushed"
    );
}

fn planned(acs: &[&str]) -> Value {
    json!({"title":"unit","ac_keys":acs,
        "description":"scope","target_uri":"urn:test"})
}

fn keyed_audit(key: &str) -> Audit<'_> {
    Audit {
        key: Some(key),
        ..CLI
    }
}

const BUILD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ATN: &str = "ATN-001";

use novalit_core::types::{AttentionDecision, AttentionDecision::*};
use novalit_store::ResolveRequest;
fn decision(decision: AttentionDecision) -> ResolveRequest<'static> {
    ResolveRequest {
        decision,
        confirm: true,
        comment: None,
        to_rev: None,
        ac_keys: None,
    }
}

fn review_fixture() -> (tempfile::TempDir, Store, Connection) {
    let (dir, db, c) = fixture();
    let db = at(db, 1700000000);
    db.create_spec(CLI, "one", "Review", "intent").unwrap();
    db.upsert_requirement(CLI, "one", "SPEC-001", 1, None, "R", "B")
        .unwrap();
    db.set_criteria(
        CLI,
        "one",
        "REQ-001",
        "append",
        &[
            json!({"kind":"PROOF","description":"spec"}),
            json!({"kind":"PROOF","description":"test"}),
            json!({"kind":"PROOF","description":"quality"}),
            json!({"kind":"HUMAN","description":"inspect"}),
        ],
    )
    .unwrap();
    db.approve_spec(CLI, "one", "SPEC-001", 1, true, None)
        .unwrap();
    db.add_webhook(
        CLI,
        "one",
        DEST,
        &["attention.resolved", "grant.issued", "task.delivered"],
        "env:DUMMY",
    )
    .unwrap();
    (dir, db, c)
}

fn review_task(db: &Store, acs: &[&str]) -> String {
    let plan = db
        .plan_tasks(CLI, "one", "SPEC-001", 1, &[planned(acs)])
        .unwrap();
    let key = plan.body["data"]["task_keys"][0].as_str().unwrap();
    key.to_owned()
}

fn submit_build(db: &Store, key: &str, hash: &str) {
    db.submit_artifact(
        CLI,
        "one",
        key,
        &json!({"artifact_uri":"urn:build","artifact_hash":hash}),
    )
    .unwrap();
}

fn review_pending(db: &Store) {
    let key = review_task(db, &["AC-001", "AC-003", "AC-004"]);
    submit_build(db, &key, BUILD);
    db.attest(
        CLI,
        "one",
        &key,
        &json!({"ac_key":"AC-001","status":"PASS","light":{"text":"3 checks passed"},"artifact_hash":BUILD}),
    )
    .unwrap();
    db.attest(
        CLI,
        "one",
        &key,
        &json!({"ac_key":"AC-003","status":"PASS","light":{"text":"3 checks passed"},"artifact_hash":BUILD}),
    )
    .unwrap();
}

fn resolve_race(choices: &[AttentionDecision]) {
    let (dir, db, c) = review_fixture();
    review_pending(&db);
    let gate = std::sync::Barrier::new(choices.len());
    let stores: Vec<_> = choices
        .iter()
        .map(|_| at(Store::open(dir.path().join("test.db")).unwrap(), 1700000001))
        .collect();
    let winners = thread::scope(|scope| {
        let workers: Vec<_> = stores
            .iter()
            .zip(choices)
            .map(|(store, &choice)| {
                let gate = &gate;
                scope.spawn(move || {
                    gate.wait();
                    (
                        choice,
                        store.resolve_attention(CLI, "one", ATN, decision(choice)),
                    )
                })
            })
            .collect();
        workers
            .into_iter()
            .filter_map(|h| match h.join().unwrap() {
                (choice, Ok(_)) => Some(choice),
                (_, Err(StoreError::Conflict)) => None,
                other => panic!("unexpected resolution: {other:?}"),
            })
            .collect::<Vec<_>>()
    });
    assert_eq!(winners.len(), 1);
    let delivered = usize::from(winners[0] == Approve);
    assert_eq!(
        scalar(
            &c,
            "SELECT decision FROM attention_items WHERE status='RESOLVED'"
        ),
        winners[0].to_string()
    );
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array((SELECT count(*) FROM delivery_grants),sum(type='attention.resolved'),sum(type='grant.issued'),sum(type='task.delivered')) FROM events"
        ),
        json!([delivered, 1, delivered, delivered]).to_string()
    );
    assert_eq!(db.verify_grants("one", None).unwrap(), Ok(delivered));
}

#[test]
fn ac_dlv_012_resolve_once() {
    let (tx, rx) = mpsc::channel();
    let handle = thread::spawn(move || {
        tx.send(std::panic::catch_unwind(|| {
            resolve_race(&[Approve; 4]);
            resolve_race(&[Approve, Reject, Cancel]);
            commit_boundary();
        }))
        .unwrap();
    });
    if let Err(e) = rx
        .recv_timeout(Duration::from_secs(20))
        .expect("resolution watchdog")
    {
        std::panic::resume_unwind(e);
    }
    handle.join().unwrap();
}

fn check_delivery(c: &Connection, mode: &str, reasons: Value) {
    use novalit_core::grant::{Grant, grant_hash};
    let grant = c
        .query_row(
            "SELECT * FROM delivery_grants WHERE grant_key='GRT-001'",
            [],
            |r| {
                let field = |name: &str| r.get::<_, String>(name).unwrap();
                Ok(Grant {
                    id: field("id").parse().unwrap(),
                    project_id: field("project_id").parse().unwrap(),
                    grant_key: field("grant_key").parse().unwrap(),
                    task_id: field("task_id").parse().unwrap(),
                    spec_rev_id: field("spec_rev_id").parse().unwrap(),
                    artifact_uri: field("artifact_uri"),
                    artifact_hash: field("artifact_hash").parse().unwrap(),
                    attestation_ids: serde_json::from_str(&field("attestation_ids")).unwrap(),
                    mode: field("mode").parse().unwrap(),
                    override_reasons: r
                        .get::<_, Option<String>>("override_reasons_json")?
                        .map(|raw| serde_json::from_str(&raw).unwrap()),
                    approved_by: r.get("approved_by")?,
                    prev_hash: field("prev_hash"),
                    grant_hash: field("grant_hash").parse().unwrap(),
                    issued_at: field("issued_at").parse().unwrap(),
                })
            },
        )
        .unwrap();
    assert_eq!(grant_hash(&grant).unwrap(), grant.grant_hash);
    assert_eq!(grant.mode.to_string(), mode);
    assert_eq!(grant.artifact_uri, "urn:build");
    assert_eq!(grant.artifact_hash.to_string(), BUILD);
    assert_eq!(grant.prev_hash, "GENESIS");
    assert_eq!(grant.approved_by.as_deref(), Some(CLI.actor));
    assert_eq!(json!(grant.override_reasons), reasons);
    assert_eq!(
        scalar(c, "SELECT json_array(count(*)) FROM webhook_outbox"),
        "[3]"
    );
    for kind in ["task.delivered", "grant.issued", "attention.resolved"] {
        let payload: String = c
            .query_row(
                "SELECT payload FROM events JOIN webhook_outbox ON event_id=events.id WHERE type=?",
                [kind],
                |r| r.get(0),
            )
            .unwrap();
        let expected = if kind == "attention.resolved" {
            json!({"task_key":"TASK-001","attention_key":ATN,"decision":"APPROVE"})
        } else {
            json!({"task_key":"TASK-001","grant_key":"GRT-001","artifact_hash":BUILD,"mode":mode,"override_reasons_json":reasons})
        };
        assert_eq!(serde_json::from_str::<Value>(&payload).unwrap(), expected);
    }
}

fn commit_boundary() {
    let (dir, db, c) = review_fixture();
    review_pending(&db);
    c.execute_batch(
        "CREATE TRIGGER abort_delivery BEFORE INSERT ON events
        WHEN NEW.type='task.delivered' AND EXISTS(SELECT 1 FROM delivery_grants)
        BEGIN SELECT RAISE(ABORT,'after grant'); END;",
    )
    .unwrap();
    let before = state(&c);
    let resolve = || db.resolve_attention(keyed_audit("commit"), "one", ATN, decision(Approve));
    assert!(resolve().unwrap_err().to_string().contains("after grant"));
    assert_eq!(state(&c), before);
    assert_eq!(
        scalar(
            &c,
            "SELECT state FROM tasks WHERE NOT EXISTS(SELECT 1 FROM delivery_grants) AND EXISTS(SELECT 1 FROM attention_items WHERE status='OPEN')"
        ),
        "NEEDS_ATTENTION"
    );
    c.execute_batch("DROP TRIGGER abort_delivery").unwrap();
    resolve().unwrap();
    drop(db);
    drop(c);
    let path = dir.path().join("test.db");
    let reopened = at(Store::open(&path).unwrap(), 1700000001);
    let c = Connection::open(&path).unwrap();
    assert_eq!(
        scalar(
            &c,
            "SELECT state FROM tasks WHERE EXISTS(SELECT 1 FROM attention_items WHERE status='RESOLVED' AND decision='APPROVE')"
        ),
        "DELIVERED"
    );
    check_delivery(&c, "HUMAN_APPROVED", Value::Null);
    assert_eq!(
        scalar(&c, "SELECT attestation_ids FROM delivery_grants"),
        scalar(
            &c,
            "SELECT json_group_array(id) FROM (SELECT id FROM attestations ORDER BY id)"
        )
    );
    assert_eq!(reopened.verify_grants("one", None).unwrap(), Ok(1));
    review_pending(&reopened);
    reopened
        .resolve_attention(CLI, "one", "ATN-002", decision(Approve))
        .unwrap();
    drop(reopened);
    drop(c);
    for (file, sql, broken) in [
        (
            "digest.db",
            "DROP TRIGGER delivery_grants_no_UPDATE; UPDATE delivery_grants SET grant_hash=artifact_hash WHERE grant_key='GRT-001'",
            "GRT-001",
        ),
        (
            "link.db",
            "DROP TRIGGER delivery_grants_no_UPDATE; UPDATE delivery_grants SET prev_hash=artifact_hash WHERE grant_key='GRT-002'",
            "GRT-002",
        ),
        (
            "binding.db",
            "DROP TRIGGER attestations_no_UPDATE; UPDATE attestations SET artifact_hash='invalid' WHERE att_key='ATT-003'",
            "GRT-002",
        ),
    ] {
        let copy = dir.path().join(file);
        fs::copy(&path, &copy).unwrap();
        Connection::open(&copy).unwrap().execute_batch(sql).unwrap();
        assert_eq!(
            Store::open(copy)
                .unwrap()
                .verify_grants("one", None)
                .unwrap(),
            Err(broken.to_owned())
        );
    }
    assert_eq!(
        Store::open(path)
            .unwrap()
            .verify_grants("one", None)
            .unwrap(),
        Ok(2)
    );
}

#[test]
fn drift_cancel_allowed() {
    let (_dir, db, c) = review_fixture();
    review_pending(&db);
    db.draft_spec(CLI, "one", "SPEC-001", "changed").unwrap();
    db.approve_spec(CLI, "one", "SPEC-001", 2, true, None)
        .unwrap();
    assert_eq!(
        scalar(
            &c,
            "SELECT reasons_json->>'$[0].code' FROM attention_items WHERE atn_key='ATN-001'"
        ),
        "SPEC_DRIFT"
    );
    let resolved = db
        .resolve_attention(CLI, "one", ATN, decision(Cancel))
        .unwrap();
    assert_eq!(resolved.body["data"]["task_state"], "CANCELED");
    assert_eq!(
        scalar(&c, "SELECT state FROM tasks WHERE task_key='TASK-001'"),
        "CANCELED"
    );
    assert_eq!(
        scalar(
            &c,
            "SELECT status||':'||decision FROM attention_items WHERE atn_key='ATN-001'"
        ),
        "RESOLVED:CANCEL"
    );
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array(count(*)) FROM events WHERE type='attention.resolved'"
        ),
        "[1]"
    );
    assert_eq!(
        scalar(&c, "SELECT json_array(count(*)) FROM delivery_grants"),
        "[0]"
    );
    assert_eq!(db.verify_grants("one", None).unwrap(), Ok(0));
}

#[test]
fn comment_length_boundaries() {
    // Override approval: 2001 chars rejected (nothing written), 2000 accepted.
    let (_dir, db, c) = review_fixture();
    let key = review_task(&db, &["AC-001"]);
    submit_build(&db, &key, BUILD);
    let too_long = "\u{e9}".repeat(2001);
    assert_eq!(too_long.chars().count(), 2001);
    // Confirm stays first: absent confirm is ConfirmRequired even when long.
    assert!(matches!(
        db.accept_task(keyed_audit("no-confirm"), "one", &key, &too_long, false),
        Err(StoreError::ConfirmRequired)
    ));
    let before = state(&c);
    let override_with =
        |comment: &str| db.accept_task(keyed_audit("long-comment"), "one", &key, comment, true);
    assert!(matches!(
        override_with(&too_long),
        Err(StoreError::Validation)
    ));
    assert_eq!(state(&c), before);
    assert_eq!(
        scalar(&c, "SELECT json_array(count(*)) FROM attention_items"),
        "[0]"
    );
    let exact = "\u{e9}".repeat(2000);
    assert_eq!(exact.chars().count(), 2000);
    let approved = override_with(&exact).unwrap();
    assert_eq!(approved.body["data"]["grant_mode"], "HUMAN_OVERRIDE");
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array(length(comment)) FROM attention_items WHERE atn_key='ATN-001'"
        ),
        "[2000]"
    );
    assert_eq!(db.verify_grants("one", None).unwrap(), Ok(1));
    // Non-APPROVE decision: 2001-char REJECT comment rejected, nothing written.
    let (_dir, db, c) = review_fixture();
    review_pending(&db);
    let too_long = "\u{e9}".repeat(2001);
    let before = state(&c);
    let reject_with = |comment: &str| {
        db.resolve_attention(
            keyed_audit("reject-long"),
            "one",
            ATN,
            ResolveRequest {
                comment: Some(comment),
                ..decision(Reject)
            },
        )
    };
    assert!(matches!(
        reject_with(&too_long),
        Err(StoreError::Validation)
    ));
    assert_eq!(state(&c), before);
    assert_eq!(
        scalar(
            &c,
            "SELECT status FROM attention_items WHERE atn_key='ATN-001'"
        ),
        "OPEN"
    );
    let exact = "\u{e9}".repeat(2000);
    let rejected = reject_with(&exact).unwrap();
    assert_eq!(rejected.body["data"]["task_state"], "REJECTED");
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array(length(comment)) FROM attention_items WHERE atn_key='ATN-001'"
        ),
        "[2000]"
    );
    assert_eq!(
        scalar(&c, "SELECT json_array(count(*)) FROM delivery_grants"),
        "[0]"
    );
    assert_eq!(db.verify_grants("one", None).unwrap(), Ok(0));
}

#[test]
fn rejection_omits_an_absent_comment() {
    let (_dir, db, c) = review_fixture();
    review_pending(&db);
    db.resolve_attention(CLI, "one", ATN, decision(AttentionDecision::Reject))
        .unwrap();
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array(json_type(payload,'$.comment') IS NULL) FROM events WHERE type='task.rejected'"
        ),
        "[1]"
    );
}

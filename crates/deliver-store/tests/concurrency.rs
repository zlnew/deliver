//! AC-DLV-019 with project isolation (001), audit order (020) and notification (021).
use deliver_core::types::ActorSource;
use deliver_store::{Audit, Request, Response, Store, StoreError};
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
    if let Ok(role) = env::var("DELIVER_TEST_WRITER") {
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
                        .env("DELIVER_TEST_WRITER", role)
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
    assert_eq!(one["stats"]["by_state"]["READY"], 1);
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
    if let Ok(role) = env::var("DELIVER_TEST_DRAIN") {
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
                .env("DELIVER_TEST_DRAIN", role)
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

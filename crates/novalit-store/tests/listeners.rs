use novalit_core::{listener::Action::*, types::ActorSource};
use novalit_store::{Audit, Store, StoreError};
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicI64, Ordering},
};

const A: Audit<'static> = Audit {
    actor: "test",
    source: ActorSource::Cli,
    key: None,
};
#[test]
fn ac_111_115_116_117_127_place_lease_loss_and_limit() {
    let dir = tempfile::tempdir().unwrap();
    let clock = Arc::new(AtomicI64::new(1700000000));
    let c = clock.clone();
    let s = Store::open(dir.path().join("test.db"))
        .unwrap()
        .with_clock(move || {
            time::OffsetDateTime::from_unix_timestamp(c.load(Ordering::SeqCst)).unwrap()
        });
    let start = || Start {
        events: vec!["spec.drafted".into()],
        limit: 1,
    };
    let act = |a| s.listen("one", "phone", &a);
    let list = || s.listeners("one").unwrap()["listeners"][0].clone();
    for p in ["one", "two"] {
        s.create_project(A, p, p, None).unwrap();
        s.create_spec(A, p, "History", "old").unwrap();
    }
    assert!(
        act(Start {
            events: vec!["unknown".into()],
            limit: 1
        })
        .is_err()
    );
    assert!(
        act(Start {
            events: vec!["spec.drafted".into()],
            limit: 0
        })
        .is_err()
    );
    let first = act(start()).unwrap()["lease"].as_str().unwrap().to_string();
    assert!(matches!(act(start()), Err(StoreError::Conflict)));
    assert!(s.forget_listener("one", "phone").is_err());
    let other = s.listen("two", "phone", &start()).unwrap()["lease"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(list()["behind"], 0);
    s.create_spec(A, "one", "New", "body").unwrap();
    s.create_spec(A, "one", "Later", "body").unwrap();
    assert_eq!(list()["behind"], 2);
    assert_eq!(
        s.listen("two", "phone", &Poll { lease: other }).unwrap()["event"],
        json!(null)
    );
    let event = act(Poll {
        lease: first.clone(),
    })
    .unwrap()["event"]
        .clone();
    assert_eq!(event["entity_key"], "SPEC-002");
    clock.fetch_add(16, Ordering::SeqCst);
    assert_eq!(list()["state"], "AWAY");
    let lease = act(start()).unwrap()["lease"].as_str().unwrap().to_string();
    assert!(act(Poll { lease: first }).is_err());
    let poll = || {
        act(Poll {
            lease: lease.clone(),
        })
        .unwrap()
    };
    assert_eq!(poll()["event"], event);
    act(Trying {
        lease: lease.clone(),
    })
    .unwrap();
    assert_eq!(list()["state"], "TRYING");
    let finish = |reason| {
        act(Finish {
            lease: lease.clone(),
            event_id: event["event_id"].as_str().unwrap().into(),
            reason,
        })
        .unwrap()
    };
    finish(Some(novalit_core::listener::Failure::Exit(7)));
    let lost = &list()["lost"][0];
    assert_eq!(lost["why"], "exit code 7");
    assert_eq!(lost["event_id"], event["event_id"]);
    assert_eq!(
        (&lost["about"], &lost["title"]),
        (&json!("SPEC-002"), &json!("New"))
    );
    assert_eq!(list()["heard"]["title"], "New");
    assert_eq!(list()["limit"], 1);
    assert_eq!(list()["behind"], 1);
    assert_eq!(poll()["stopped"], true);
    assert_eq!(list()["state"], "STOPPED");
    clock.fetch_add(16, Ordering::SeqCst);
    let lease = act(start()).unwrap()["lease"].as_str().unwrap().to_string();
    let poll = || {
        act(Poll {
            lease: lease.clone(),
        })
        .unwrap()
    };
    assert_eq!(poll()["stopped"], true);
    clock.fetch_add(3, Ordering::SeqCst);
    act(Release {
        lease: lease.clone(),
    })
    .unwrap();
    assert!(matches!(act(Renew { lease }), Err(StoreError::Conflict)));
    // It is away since it was released, not since it started.
    clock.fetch_add(60, Ordering::SeqCst);
    assert_eq!(list()["since"], "2023-11-14T22:13:55.000Z");
    // What will be called again waits. It is not lost any more.
    s.again("one", "phone").unwrap();
    assert_eq!(list()["state"], "AWAY");
    assert_eq!(
        (&list()["lost"], &list()["behind"]),
        (&json!([]), &json!(2))
    );
    let lease = act(start()).unwrap()["lease"].as_str().unwrap().to_owned();
    let poll = || {
        act(Poll {
            lease: lease.clone(),
        })
        .unwrap()
    };
    assert_eq!(poll()["event"], event);
    act(Finish {
        lease: lease.clone(),
        event_id: event["event_id"].as_str().unwrap().into(),
        reason: None,
    })
    .unwrap();
    assert_eq!(list()["lost"], json!([]));
    assert_eq!(poll()["stopped"], true);
    s.again("one", "phone").unwrap();
    assert_eq!(poll()["event"]["entity_key"], "SPEC-003");
    assert_eq!(
        s.list_events("one", None, Some(50), None).unwrap()["data"]["events"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    clock.fetch_add(16, Ordering::SeqCst);
    s.forget_listener("one", "phone").unwrap();
    assert_eq!(s.listeners("one").unwrap()["listeners"], json!([]));
}

#[test]
fn ac_114_upgrade_removes_tables_but_keeps_old_events() {
    use novalit_store::migrate::{MIGRATIONS, apply_migration};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    let mut db = rusqlite::Connection::open(&path).unwrap();
    for m in MIGRATIONS
        .iter()
        .take_while(|m| !m.sql.contains("DROP TABLE webhook_outbox"))
    {
        apply_migration(&mut db, m.version, m.sql).unwrap();
    }
    db.execute_batch("INSERT INTO projects VALUES('p','one','One',NULL,NULL,'then');
 INSERT INTO events VALUES('00000000000000000000000001','p','webhook.added','WH-001','a','cli','{}','then');
 INSERT INTO webhooks VALUES('h','p','WH-001','https://example.invalid','[]','env:TEST',1,'then');
 INSERT INTO webhook_outbox(id,webhook_id,event_id,status,next_attempt_at,created_at) VALUES('d','h','00000000000000000000000001','PENDING','then','then');").unwrap();
    drop(db);
    let store = Store::open(path).unwrap();
    let history = store
        .search_events(
            "one",
            novalit_store::EventFilter {
                kind: Some("webhook.added"),
                ..Default::default()
            },
            None,
            None,
        )
        .unwrap();
    assert_eq!(history["data"]["events"][0]["entity_key"], "WH-001");
    assert_eq!(
        store
            .read_connection()
            .unwrap()
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name IN ('webhooks','webhook_outbox')",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}

#[test]
fn ac_116_117_lease_renewal_and_rolling_hour() {
    let dir = tempfile::tempdir().unwrap();
    let clock = Arc::new(AtomicI64::new(1700000000));
    let c = clock.clone();
    let s = Store::open(dir.path().join("test.db"))
        .unwrap()
        .with_clock(move || {
            time::OffsetDateTime::from_unix_timestamp(c.load(Ordering::SeqCst)).unwrap()
        });
    s.create_project(A, "one", "One", None).unwrap();
    let send = |action| s.listen("one", "phone", &action);
    let start = || {
        send(Start {
            events: vec!["spec.drafted".into()],
            limit: 2,
        })
    };
    let lease = start().unwrap()["lease"].as_str().unwrap().to_owned();
    clock.fetch_add(10, Ordering::SeqCst);
    send(Renew {
        lease: lease.clone(),
    })
    .unwrap();
    clock.fetch_add(10, Ordering::SeqCst);
    assert!(matches!(start(), Err(StoreError::Conflict)));
    let call = |lease: &str| {
        s.create_spec(A, "one", "New", "test").unwrap();
        let event = send(Poll {
            lease: lease.into(),
        })
        .unwrap()["event"]
            .clone();
        assert!(
            send(Finish {
                lease: lease.into(),
                event_id: "unrelated".into(),
                reason: None
            })
            .is_err()
        );
        send(Finish {
            lease: lease.into(),
            event_id: event["event_id"].as_str().unwrap().into(),
            reason: None,
        })
        .unwrap();
    };
    call(&lease);
    clock.fetch_add(3600, Ordering::SeqCst);
    let lease = start().unwrap()["lease"].as_str().unwrap().to_owned();
    call(&lease);
    send(Release { lease }).unwrap();
    let lease = start().unwrap()["lease"].as_str().unwrap().to_owned();
    call(&lease);
    assert_eq!(
        s.listeners("one").unwrap()["listeners"][0]["state"],
        "STOPPED"
    );
    clock.fetch_add(3601, Ordering::SeqCst);
    let lease = start().unwrap()["lease"].as_str().unwrap().to_owned();
    assert_eq!(send(Poll { lease }).unwrap()["stopped"], true);
}

#[test]
fn ac_111_116_sleep_preserves_ownership_until_replaced_or_forgotten() {
    let dir = tempfile::tempdir().unwrap();
    let clock = Arc::new(AtomicI64::new(1700000000));
    let c = clock.clone();
    let s = Store::open(dir.path().join("sleep.db"))
        .unwrap()
        .with_clock(move || {
            time::OffsetDateTime::from_unix_timestamp(c.load(Ordering::SeqCst)).unwrap()
        });
    s.create_project(A, "one", "One", None).unwrap();
    let act = |a| s.listen("one", "phone", &a);
    let start = || {
        act(Start {
            events: vec!["spec.drafted".into()],
            limit: 2,
        })
    };
    let lease = start().unwrap()["lease"].as_str().unwrap().to_owned();
    s.create_spec(A, "one", "First", "body").unwrap();
    let poll = || {
        act(Poll {
            lease: lease.clone(),
        })
        .unwrap()["event"]
            .clone()
    };
    let finish = |event: &serde_json::Value| Finish {
        lease: lease.clone(),
        event_id: event["event_id"].as_str().unwrap().into(),
        reason: None,
    };
    let first = poll();
    clock.fetch_add(18, Ordering::SeqCst);
    act(finish(&first)).unwrap();
    assert!(matches!(start(), Err(StoreError::Conflict)));
    // The reply was lost after commit. A second acknowledgement costs no extra call.
    act(finish(&first)).unwrap();
    s.create_spec(A, "one", "Second", "body").unwrap();
    let second = poll();
    assert_eq!(second["entity_key"], "SPEC-002");
    clock.fetch_add(18, Ordering::SeqCst);
    let replacement = start().unwrap()["lease"].as_str().unwrap().to_owned();
    assert!(matches!(act(finish(&second)), Err(StoreError::Conflict)));
    act(Finish {
        lease: replacement.clone(),
        event_id: second["event_id"].as_str().unwrap().into(),
        reason: None,
    })
    .unwrap();
    clock.fetch_add(18, Ordering::SeqCst);
    s.forget_listener("one", "phone").unwrap();
    assert!(matches!(
        act(Renew { lease: replacement }),
        Err(StoreError::Conflict)
    ));
}

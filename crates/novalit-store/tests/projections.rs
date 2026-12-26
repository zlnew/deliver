//! AC-DLV-015 (TASK-016): read projections, Markdown export and doctor.
//! Expected key sets and golden files are hand-written literals.

use novalit_core::types::ActorSource;
use novalit_store::db::{Connection, Store};
use novalit_store::{Audit, StoreError};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::mpsc;
use std::time::Duration;

const AUDIT: Audit<'static> = Audit {
    actor: "alice",
    source: ActorSource::Cli,
    key: None,
};
const H1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const H2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const H3: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

fn key_set(v: &Value) -> BTreeSet<String> {
    v.as_object().expect("object").keys().cloned().collect()
}
fn keys(list: &[&str]) -> BTreeSet<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}
fn scalar_text(c: &Connection, sql: &str) -> String {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}
fn scalar_int(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

/// Validate all 64 digits against the stored grant before normalizing random hashes.
fn check_codes(s: &Store, slug: &str, md: &str, count: usize) -> String {
    let mut grant = None;
    let mut seen = 0;
    let mut normalized = String::new();
    for line in md.split_inclusive('\n') {
        if let Some((_, key)) = line.split_once("(receipt number ") {
            grant = Some(key.trim_end_matches(")\n"));
        }
        if let Some(code) = line.strip_prefix("  Code of this receipt: ") {
            let code = code.trim_end_matches('\n');
            assert_eq!(code.len(), 64);
            assert!(
                code.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            );
            assert_ne!(code, "0".repeat(64));
            assert_eq!(
                code,
                s.show_grant(slug, grant.take().unwrap()).unwrap()["grant_hash"]
            );
            normalized.push_str("  Code of this receipt: <hash>\n");
            seen += 1;
        } else {
            normalized.push_str(line);
        }
    }
    assert_eq!(seen, count);
    normalized
}

fn claimed(s: &Store, slug: &str, spec: &str, rev: i64, task: Value) -> String {
    let a = AUDIT;
    let r = s.plan_tasks(a, slug, spec, rev, &[task]).unwrap();
    r.body["data"]["task_keys"][0].as_str().unwrap().to_owned()
}
fn planned(s: &Store, slug: &str, spec: &str, rev: i64, task: Value) -> String {
    s.plan_tasks(AUDIT, slug, spec, rev, &[task]).unwrap().body["data"]["task_keys"][0]
        .as_str()
        .unwrap()
        .to_owned()
}
fn bind(s: &Store, slug: &str, k: &str, uri: &str, h: &str) {
    s.submit_artifact(
        AUDIT,
        slug,
        k,
        &json!({"artifact_uri": uri, "artifact_hash": h}),
    )
    .unwrap();
}
fn attest(s: &Store, slug: &str, k: &str, ac: &str, h: &str, summary: Option<&str>) -> Value {
    let mut body = json!({"ac_key": ac, "artifact_hash": h, "status": "PASS","light":{"text":"3 checks passed"}});
    if let Some(text) = summary {
        body["summary"] = json!(text);
    }
    s.attest(AUDIT, slug, k, &body).unwrap().body["data"].clone()
}

#[test]
fn a4_search() {
    use novalit_store::EventFilter;
    let (_dir, s, db, _) = fixture();
    let search = |slug, q: &str, cursor: Option<&str>| {
        s.search_events(
            slug,
            EventFilter {
                q: Some(q),
                order: Some("desc"),
                ..Default::default()
            },
            Some(1),
            cursor,
        )
    };
    let first = search("one", "  ALPHA\u{2003}alice ", None).unwrap();
    let cursor = first["meta"]["next_cursor"].as_str().unwrap();
    let next = search("one", "alpha alice", Some(cursor)).unwrap();
    assert!(
        first["data"]["events"][0]["event_id"].as_str()
            > next["data"]["events"][0]["event_id"].as_str()
    );
    assert!(search("one", "alice", Some(cursor)).is_err());
    for q in [" ", "a\0b", &"é".repeat(201)] {
        assert!(search("one", q, None).is_err());
    }
    for q in ["%", "*", "x' OR 1=1 --"] {
        assert_eq!(search("one", q, None).unwrap()["data"]["events"], json!([]));
    }
    db.execute("INSERT INTO events SELECT '00000000000000000000000001',id,'task.created','TASK-001','a','cli','{}','x' FROM projects WHERE slug='two'",[]).unwrap();
    assert_eq!(
        search("two", "Alpha", None).unwrap()["data"]["events"],
        json!([])
    );
    let title = s
        .search_events(
            "one",
            EventFilter {
                q: Some("build"),
                kind: Some("task.created"),
                ..Default::default()
            },
            None,
            None,
        )
        .unwrap();
    assert_eq!(title["data"]["events"].as_array().unwrap().len(), 2);
}

#[test]
fn a4_measured_search() {
    use novalit_store::EventFilter;
    use std::time::Instant;
    let (_dir, s, db, _) = fixture();
    db.execute_batch("INSERT INTO projects VALUES('perf','perf','Benchmark',NULL,NULL,'x');
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100000)
        INSERT INTO events SELECT printf('%026d',i),'perf','task.created','TASK-001','writer','cli',
        json_object('task_key','TASK-001','summary',printf('%0470d',i)),'2026-12-19T14:00:00.000Z' FROM n;").unwrap();
    for order in ["asc", "desc"] {
        let mut times = Vec::new();
        for i in 0..if cfg!(debug_assertions) { 1 } else { 20 } {
            std::thread::scope(|scope| {
                let reader = scope.spawn(|| {
                    let start = Instant::now();
                    let page = s
                        .search_events(
                            "perf",
                            EventFilter {
                                order: Some(order),
                                q: Some("task writer absent"),
                                ..Default::default()
                            },
                            None,
                            None,
                        )
                        .unwrap();
                    assert_eq!(page["data"]["events"], json!([]));
                    start.elapsed()
                });
                if i == 0 {
                    std::thread::sleep(Duration::from_millis(20));
                    db.execute("UPDATE projects SET name='Updated' WHERE slug='perf'", [])
                        .unwrap();
                    assert!(!reader.is_finished(), "writer blocked until scan completed");
                }
                times.push(reader.join().unwrap());
            });
        }
        times.sort();
        eprintln!(
            "{order} runs={} median={:?} slowest={:?}",
            times.len(),
            (times[(times.len() - 1) / 2] + times[times.len() / 2]) / 2,
            times.last().unwrap()
        );
    }
}

#[test]
fn a5_preview_matches_approval_without_writes() {
    let (_dir, s, db, _) = fixture();
    s.draft_spec(AUDIT, "one", "SPEC-001", "changed").unwrap();
    let version = scalar_int(&db, "PRAGMA data_version");
    let data = s.spec_impact("one", "SPEC-001", 2).unwrap();
    assert_eq!(scalar_int(&db, "PRAGMA data_version"), version);
    assert_eq!(
        data["affected_tasks"],
        json!([
            {"task_key":"TASK-002","state":"NEEDS_ATTENTION","title":"Alpha review","rev":1},
            {"task_key":"TASK-003","state":"OPEN","title":"Alpha followup","rev":1}
        ])
    );
    let approved = s
        .approve_spec(AUDIT, "one", "SPEC-001", 2, true, None)
        .unwrap();
    assert_eq!(
        approved.body["data"]["drifted_tasks"],
        json!(["TASK-002", "TASK-003"])
    );
}

#[test]
fn a6_outbox_event_and_task() {
    let (_dir, s, _, _) = fixture();
    s.add_webhook(
        AUDIT,
        "one",
        "https://example.invalid:8443/events",
        &["spec.drafted", "grant.issued", "task.created"],
        "env:DUMMY",
    )
    .unwrap();
    s.create_spec(AUDIT, "one", "New", "content").unwrap();
    let task = claimed(
        &s,
        "one",
        "SPEC-002",
        1,
        json!({"title":"New task","ac_keys":["AC-004"]}),
    );
    bind(&s, "one", &task, "urn:build:test", H1);
    attest(&s, "one", &task, "AC-004", H1, None);
    let page = s.list_outbox("one", None, 50, None).unwrap();
    let rows = &page["data"]["outbox"];
    assert_eq!(rows[0]["event_type"], "spec.drafted");
    assert_eq!(rows[0].get("task_key"), Some(&Value::Null));
    assert_eq!(rows[0].get("task_title"), Some(&Value::Null));
    for (i, kind) in [(1, "task.created"), (2, "grant.issued")] {
        assert_eq!(rows[i]["event_type"], kind);
        assert_eq!(rows[i]["task_key"], task);
        assert_eq!(rows[i]["task_title"], "New task");
    }
}

fn fixture() -> (tempfile::TempDir, Store, Connection, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("projections.db");
    let s = Store::open(&path)
        .unwrap()
        .with_clock(|| time::OffsetDateTime::UNIX_EPOCH);
    let a = AUDIT;
    s.create_project(a, "one", "One", None).unwrap();
    s.create_project(a, "two", "Two", None).unwrap();
    // SPEC-001
    s.create_spec(a, "one", "Alpha", "Alpha intent.").unwrap();
    s.upsert_requirement(a, "one", "SPEC-001", 1, None, "Alpha req", "Alpha body.")
        .unwrap();
    s.set_criteria(
        a,
        "one",
        "REQ-001",
        "append",
        &[
            json!({"kind":"PROOF", "description": "alpha spec gate"}),
            json!({"kind":"PROOF","description":"alpha test gate"}),
            json!({"kind":"HUMAN","description":"alpha quality"}),
        ],
    )
    .unwrap();
    s.approve_spec(a, "one", "SPEC-001", 1, true, None).unwrap();
    // SPEC-002
    s.create_spec(a, "one", "Beta", "Beta intent.").unwrap();
    s.upsert_requirement(a, "one", "SPEC-002", 1, None, "Beta req", "Beta body.")
        .unwrap();
    // REQ-002 is the second requirement key allocated in the project.
    s.set_criteria(
        a,
        "one",
        "REQ-002",
        "append",
        &[json!({"kind":"PROOF", "description": "beta test gate"})],
    )
    .unwrap();
    s.approve_spec(a, "one", "SPEC-002", 1, true, None).unwrap();

    // TASK-001: delivered AUTO on SPEC-001 (GRT-001, ATT-001/002).
    let t1 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha build", "ac_keys": ["AC-002", "AC-001"]}),
    );
    assert_eq!(t1, "TASK-001");
    bind(&s, "one", &t1, "urn:build:alpha", H1);
    assert_eq!(
        attest(&s, "one", &t1, "AC-001", H1, Some("spec ok"))["att_key"],
        "ATT-001"
    );
    let delivered = attest(&s, "one", &t1, "AC-002", H1, Some("tests ok"));
    assert_eq!(delivered["grant_key"], "GRT-001");

    // TASK-002: medium risk, superseded receipt, then OPEN attention (ATN-001).
    let t2 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title":"Alpha review","ac_keys":["AC-001","AC-002","AC-003"]}),
    );
    assert_eq!(t2, "TASK-002");
    bind(&s, "one", &t2, "urn:build:review", H2);
    assert_eq!(
        attest(&s, "one", &t2, "AC-001", H2, Some("first pass"))["att_key"],
        "ATT-003"
    );
    assert_eq!(
        attest(&s, "one", &t2, "AC-001", H2, Some("second pass"))["att_key"],
        "ATT-004"
    );
    let stopped = attest(&s, "one", &t2, "AC-002", H2, None);
    assert_eq!(stopped["attention_key"], "ATN-001");

    // TASK-003: DRAFT depending on the delivered TASK-001.
    let t3 = planned(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha followup", "ac_keys": ["AC-002"]}),
    );
    assert_eq!(t3, "TASK-003");

    // TASK-004: delivered AUTO on SPEC-002 (GRT-002, ATT-006).
    let t4 = claimed(
        &s,
        "one",
        "SPEC-002",
        1,
        json!({"title": "Beta build", "ac_keys": ["AC-004"]}),
    );
    assert_eq!(t4, "TASK-004");
    bind(&s, "one", &t4, "urn:build:gamma", H3);
    assert_eq!(
        attest(&s, "one", &t4, "AC-004", H3, None)["grant_key"],
        "GRT-002"
    );

    // TASK-005: DRAFT on SPEC-002.
    let t5 = planned(
        &s,
        "one",
        "SPEC-002",
        1,
        json!({"title": "Beta followup", "ac_keys": ["AC-004"]}),
    );
    assert_eq!(t5, "TASK-005");

    let c = Connection::open(&path).unwrap();
    (dir, s, c, path)
}

#[test]
fn a2_all_revisions_independent_of_filters() {
    let (_dir, s, _, _) = fixture();
    assert_eq!(s.show_project("one").unwrap()["stats"]["draft_specs"], 0);
    s.draft_spec(AUDIT, "one", "SPEC-001", "Revised").unwrap();
    let old = s.show_spec("one", "SPEC-001", Some(1)).unwrap();
    let revisions = json!([{"rev":1,"status":"APPROVED","approved_at":old["approved_at"],"proposal":null},{"rev":2,"status":"DRAFT","approved_at":null,"proposal":{"state":"WRITING","by":null,"at":null,"words":null}}]);
    assert_eq!(old["revisions"], revisions);
    assert_eq!(
        s.list_specs("one", Some("DRAFT"), None, None).unwrap()["data"]["specs"][0]["revisions"],
        revisions
    );
    assert_eq!(
        s.list_projects(None, 1, None).unwrap()["data"]["projects"][0]["stats"]["draft_specs"],
        1
    );
}

const SPEC_LIST_KEYS: &[&str] = &[
    "proposal",
    "revisions",
    "proven",
    "reqs",
    "approval_note",
    "approved_at",
    "approved_by",
    "content",
    "content_hash",
    "created_at",
    "created_by",
    "id",
    "project",
    "rev",
    "spec_key",
    "status",
    "title",
];
const TASK_LIST_KEYS: &[&str] = &[
    "questions",
    "checks",
    "needs_new_work",
    "artifact_hash",
    "artifact_uri",
    "submitted_by",
    "created_at",
    "description",
    "id",
    "project",
    "rev",
    "spec_drift_flag",
    "spec_drift_rev",
    "spec_key",
    "state",
    "target_uri",
    "task_key",
    "title",
    "updated_at",
];
const ATT_KEYS: &[&str] = &[
    "ac_key",
    "artifact_hash",
    "att_key",
    "attestor",
    "created_at",
    "evidence_uri",
    "light",
    "id",
    "project",
    "source",
    "status",
    "summary",
    "task_key",
    "void_reason",
    "voided_at",
];
const ATN_LIST_KEYS: &[&str] = &[
    "task_title",
    "attention_key",
    "comment",
    "created_at",
    "decision",
    "id",
    "project",
    "reasons",
    "resolved_at",
    "resolved_by",
    "resolved_src",
    "status",
    "task_key",
];
const GRANT_KEYS: &[&str] = &[
    "approved_by",
    "artifact_hash",
    "artifact_uri",
    "attestation_ids",
    "grant_hash",
    "grant_key",
    "id",
    "issued_at",
    "mode",
    "override_reasons_json",
    "prev_hash",
    "project",
    "project_id",
    "rev",
    "spec_key",
    "spec_rev_id",
    "task_id",
    "task_key",
];
const EVENT_KEYS: &[&str] = &[
    "actor",
    "created_at",
    "entity_key",
    "event_id",
    "payload",
    "project",
    "source",
    "type",
];

/// TASK-016 gaps: a HUMAN_OVERRIDE grant exercises the decoded
/// `override_reasons_json` array path (read.rs `json(...)` wrapper and
/// report override reason branch), and seeded outbox rows exercise
/// doctor's per-status counts and `wal_bytes`.
fn override_and_outbox_projections() {
    let (_dir, s, c, _path) = fixture();
    // Webhook registered before the probe tasks: only `task.created`
    // events enqueue outbox rows, keeping the row count exact.
    s.add_webhook(
        AUDIT,
        "one",
        "https://example.invalid:8443/events",
        &["task.created"],
        "env:DUMMY",
    )
    .unwrap();

    // TASK-006: medium risk, complete fresh PASS -> OPEN attention whose
    // sole stop reason is LOW_RISK_REQUIRED.
    let t6 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha override", "ac_keys": ["AC-001"]}),
    );
    assert_eq!(t6, "TASK-006");
    bind(&s, "one", &t6, "urn:build:override", H1);
    let resolved = s.accept_task(AUDIT, "one", &t6, "reviewed", true).unwrap();
    assert_eq!(resolved.body["data"]["grant_key"], "GRT-003");
    assert_eq!(resolved.body["data"]["grant_mode"], "HUMAN_OVERRIDE");
    assert_eq!(resolved.body["data"]["task_state"], "DELIVERED");

    // Hand-written expected reasons; the raw stored column must decode to
    // exactly this array (not a JSON string).
    let expected_reasons = json!([
    {"code":"MISSING_EVIDENCE","ac_key":"AC-001","detail":"No result"}
        ]);
    let raw_reasons = scalar_text(
        &c,
        "SELECT override_reasons_json FROM delivery_grants WHERE grant_key='GRT-003'",
    );
    let parsed_reasons: Value = serde_json::from_str(&raw_reasons).unwrap();
    assert!(parsed_reasons.is_array(), "raw reasons decode to an array");
    assert_eq!(parsed_reasons, expected_reasons);
    let codes: Vec<&str> = parsed_reasons
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["code"].as_str().unwrap())
        .collect();
    assert_eq!(codes, ["MISSING_EVIDENCE"]);

    // Grant detail and list expose the decoded array and the mode.
    let grant = s.show_grant("one", "GRT-003").unwrap();
    assert_eq!(key_set(&grant), keys(GRANT_KEYS), "override grant keys");
    assert_eq!(grant["mode"], "HUMAN_OVERRIDE");
    assert_eq!(grant["task_key"], "TASK-006");
    assert!(grant["override_reasons_json"].is_array());
    assert_eq!(grant["override_reasons_json"], expected_reasons);
    let grant_page = s.list_grants("one", None, None, None).unwrap();
    let grant_items = grant_page["data"]["grants"].as_array().unwrap().clone();
    assert_eq!(grant_items.len(), 3);
    let listed = grant_items
        .iter()
        .find(|g| g["grant_key"] == "GRT-003")
        .unwrap();
    assert_eq!(listed["mode"], "HUMAN_OVERRIDE");
    assert_eq!(listed, &grant, "grant list/detail agree");
    let t6_detail = s.show_task("one", "TASK-006").unwrap();
    assert_eq!(t6_detail["grant"], grant);

    for (scope, count) in [(None, 3), (Some("SPEC-001"), 2)] {
        let md = s.export_markdown("one", scope).unwrap();
        check_codes(&s, "one", &md, count);
        assert!(md.contains("- Alpha override: Approved anyway (receipt number GRT-003)\n"));
        assert!(md.contains("No result"));
    }

    // Outbox: seed distinct per-status counts so swapping any two in
    // doctor still fails: PENDING=3, DELIVERING=2, SENT=1, DEAD=0.
    // TASK-006's `task.created` row is claimed and left DELIVERING; a
    // second task's row is claimed and completed (SENT); a third task's
    // row is claimed and left DELIVERING; three further tasks' rows stay
    // PENDING. Claims take the oldest PENDING row, so order matters.
    let delivering = s.claim_delivery("one").unwrap().unwrap();
    assert_eq!(delivering.event["type"], "task.created");
    assert_eq!(delivering.event["entity_key"], "TASK-006");
    let t7 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha outbox sent", "ac_keys": ["AC-001"]}),
    );
    assert_eq!(t7, "TASK-007");
    let sent = s.claim_delivery("one").unwrap().unwrap();
    assert_eq!(sent.event["entity_key"], "TASK-007");
    s.complete_delivery("one", &sent.id, &sent.lease_token, true)
        .unwrap();
    let t8 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha outbox delivering", "ac_keys": ["AC-001"]}),
    );
    assert_eq!(t8, "TASK-008");
    let t9 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha outbox pending one", "ac_keys": ["AC-001"]}),
    );
    assert_eq!(t9, "TASK-009");
    let t10 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha outbox pending two", "ac_keys": ["AC-001"]}),
    );
    assert_eq!(t10, "TASK-010");
    // Oldest PENDING is TASK-008's row; leave it DELIVERING (second one).
    let delivering2 = s.claim_delivery("one").unwrap().unwrap();
    assert_eq!(delivering2.event["entity_key"], "TASK-008");
    let t11 = claimed(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title": "Alpha outbox pending three", "ac_keys": ["AC-001"]}),
    );
    assert_eq!(t11, "TASK-011");
    drop(delivering);
    drop(delivering2);

    // Raw SQL oracle and doctor must agree on the exact literal counts.
    for (status, expected) in [("PENDING", 3), ("DELIVERING", 2), ("SENT", 1), ("DEAD", 0)] {
        assert_eq!(
            scalar_int(
                &c,
                &format!("SELECT count(*) FROM webhook_outbox WHERE status='{status}'"),
            ),
            expected,
            "raw outbox count {status}"
        );
    }
    let doctor = s.doctor().unwrap();
    assert_eq!(doctor["grant_chain_ok"], true);
    assert_eq!(
        doctor["outbox"],
        json!({"PENDING": 3, "DELIVERING": 2, "SENT": 1, "DEAD": 0})
    );
    let wal_bytes = doctor["wal"]["wal_bytes"].as_u64().unwrap();
    assert!(wal_bytes > 0, "wal_bytes after writes: {wal_bytes}");
}

fn inner() {
    let (_dir, s, c, path) = fixture();

    // --- (a) scoped golden exports -------------------------------------
    let all_raw = s.export_markdown("one", None).unwrap();
    let all = check_codes(&s, "one", &all_raw, 2);
    assert_eq!(all, include_str!("golden/export-all.md"));
    let scoped_raw = s.export_markdown("one", Some("SPEC-001")).unwrap();
    let scoped = check_codes(&s, "one", &scoped_raw, 1);
    assert_eq!(scoped, include_str!("golden/export-spec-alpha.md"));
    assert!(
        !scoped.contains("SPEC-002")
            && !scoped.contains("TASK-004")
            && !scoped.contains("ATT-006")
            && !scoped.contains("GRT-002")
    );
    assert!(matches!(
        s.export_markdown("one", Some("SPEC-999")),
        Err(StoreError::NotFound)
    ));
    assert!(matches!(
        s.export_markdown("one", Some("bogus")),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        s.export_markdown("ghost", None),
        Err(StoreError::NotFound)
    ));
    let rendered = s.render_spec_markdown("one", "SPEC-001").unwrap();
    assert!(rendered.starts_with("# SPEC-001: Alpha\n"), "{rendered}");
    assert!(rendered.contains("#### REQ-001: Alpha req"));
    assert!(!rendered.contains("TASK-001"));
    assert!(rendered.ends_with('\n') && !rendered.ends_with("\n\n"));

    // Snapshot DB state; every read below must leave it unchanged.
    let db_state = || {
        json!({
            "events": scalar_int(&c, "SELECT count(*) FROM events"),
            "events_max": scalar_text(&c, "SELECT coalesce(max(id),'') FROM events"),
            "counters": scalar_int(&c, "SELECT coalesce(sum(next_val),0) FROM project_counters"),
            "attestations": scalar_int(&c, "SELECT count(*) FROM attestations"),
            "grants": scalar_int(&c, "SELECT count(*) FROM delivery_grants"),
            "attention": scalar_int(&c, "SELECT count(*) FROM attention_items"),
            "outbox": scalar_int(&c, "SELECT count(*) FROM webhook_outbox"),
            "idem": scalar_int(&c, "SELECT count(*) FROM idempotency_keys"),
        })
    };
    let before = db_state();

    // --- (b) detail vs list fields -------------------------------------
    // Specs.
    let spec_page = s.list_specs("one", None, None, None).unwrap();
    assert_eq!(
        spec_page["meta"],
        json!({"project": "one", "next_cursor": null})
    );
    let spec_items = spec_page["data"]["specs"].as_array().unwrap().clone();
    assert_eq!(spec_items.len(), 2);
    for item in &spec_items {
        assert_eq!(key_set(item), keys(SPEC_LIST_KEYS), "spec list keys");
        assert_eq!(
            key_set(&item["reqs"][0]),
            keys(&["req_key", "title", "proof"])
        );
    }
    let spec_detail = s.show_spec("one", "SPEC-001", None).unwrap();
    let mut detail_keys = keys(SPEC_LIST_KEYS);
    detail_keys.insert("reqs".to_owned());
    assert_eq!(key_set(&spec_detail), detail_keys, "spec detail keys");
    assert_eq!(
        spec_detail["reqs"][0]["criteria"].as_array().unwrap().len(),
        3
    );
    for field in SPEC_LIST_KEYS {
        if *field == "reqs" {
            assert_eq!(
                spec_items[0]["reqs"][0]["proof"],
                spec_detail["reqs"][0]["proof"]
            );
            continue;
        }
        assert_eq!(
            spec_items[0][*field], spec_detail[*field],
            "spec shared {field}"
        );
    }

    // Tasks.
    let task_page = s.list_tasks("one", None, None, None, None).unwrap();
    let task_items = task_page["data"]["tasks"].as_array().unwrap().clone();
    assert_eq!(task_items.len(), 5);
    for item in &task_items {
        assert_eq!(key_set(item), keys(TASK_LIST_KEYS), "task list keys");
    }
    let mut task_detail_keys = keys(TASK_LIST_KEYS);
    task_detail_keys.insert("file".to_owned());
    for extra in ["criteria", "attestations", "attention", "grant"] {
        task_detail_keys.insert(extra.to_owned());
    }
    let t1_detail = s.show_task("one", "TASK-001").unwrap();
    assert_eq!(key_set(&t1_detail), task_detail_keys, "task detail keys");
    for field in TASK_LIST_KEYS {
        assert_eq!(
            task_items[0][*field], t1_detail[*field],
            "task shared {field}"
        );
    }
    // Gate order: SPEC (AC-001) before DETERMINISTIC (AC-002) despite input order.
    let acs: Vec<&str> = t1_detail["criteria"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["ac_key"].as_str().unwrap())
        .collect();
    assert_eq!(acs, ["AC-001", "AC-002"]);
    assert_eq!(t1_detail["attention"], Value::Null);
    assert_eq!(t1_detail["grant"]["grant_key"], "GRT-001");
    assert_eq!(t1_detail["attestations"].as_array().unwrap().len(), 2);

    let t3_detail = s.show_task("one", "TASK-003").unwrap();
    assert_eq!(t3_detail["grant"], Value::Null);
    assert_eq!(t3_detail["attention"], Value::Null);

    let t2_detail = s.show_task("one", "TASK-002").unwrap();
    assert_eq!(t2_detail["attention"]["attention_key"], "ATN-001");
    assert_eq!(t2_detail["grant"], Value::Null);

    // Attestations: list (incl. voided) vs bundle active entries agree.
    let atts = s
        .list_attestations("one", "TASK-002", true, None, None)
        .unwrap();
    let att_items = atts["data"]["attestations"].as_array().unwrap().clone();
    assert_eq!(att_items.len(), 3);
    for item in &att_items {
        assert_eq!(key_set(item), keys(ATT_KEYS), "attestation keys");
    }
    assert_eq!(att_items[0]["att_key"], "ATT-003");
    assert_eq!(att_items[0]["summary"], "first pass");
    assert_eq!(att_items[0]["void_reason"], "SUPERSEDED");
    assert!(att_items[0]["voided_at"].is_string());
    let active = s
        .list_attestations("one", "TASK-002", false, None, None)
        .unwrap();
    assert_eq!(active["data"]["attestations"].as_array().unwrap().len(), 2);
    let bundle_atts = t2_detail["attestations"].as_array().unwrap().clone();
    assert_eq!(bundle_atts.len(), 2);
    for (from_list, from_bundle) in active["data"]["attestations"]
        .as_array()
        .unwrap()
        .iter()
        .zip(&bundle_atts)
    {
        assert_eq!(from_list, from_bundle, "attestation list/bundle agree");
    }

    // Attention: list omits task/attestations; detail adds both.
    let atn_page = s.list_attention("one", Some("OPEN"), None, None).unwrap();
    let atn_items = atn_page["data"]["items"].as_array().unwrap().clone();
    assert_eq!(atn_items.len(), 1);
    assert_eq!(
        key_set(&atn_items[0]),
        keys(ATN_LIST_KEYS),
        "attention list keys"
    );
    assert_eq!(atn_items[0]["reasons"][0]["code"], "HUMAN_CRITERION");
    let atn_detail = s.show_attention("one", "ATN-001").unwrap();
    let mut atn_detail_keys = keys(ATN_LIST_KEYS);
    atn_detail_keys.insert("task".to_owned());
    atn_detail_keys.insert("attestations".to_owned());
    assert_eq!(
        key_set(&atn_detail),
        atn_detail_keys,
        "attention detail keys"
    );
    for field in ATN_LIST_KEYS {
        assert_eq!(
            atn_items[0][*field], atn_detail[*field],
            "attention shared {field}"
        );
    }
    assert_eq!(key_set(&atn_detail["task"]), keys(TASK_LIST_KEYS));
    assert_eq!(atn_detail["task"]["task_key"], "TASK-002");
    assert_eq!(atn_detail["attestations"].as_array().unwrap().len(), 3);
    assert_eq!(atn_detail["attestations"][0]["void_reason"], "SUPERSEDED");

    // Grants: list and detail identical, exact keys.
    let grant_page = s.list_grants("one", None, None, None).unwrap();
    let grant_items = grant_page["data"]["grants"].as_array().unwrap().clone();
    assert_eq!(grant_items.len(), 2);
    for item in &grant_items {
        assert_eq!(key_set(item), keys(GRANT_KEYS), "grant keys");
    }
    let g1 = s.show_grant("one", "GRT-001").unwrap();
    assert_eq!(g1, grant_items[0]);

    // --- (c) exclusive ID pages ----------------------------------------
    let mut seen_ids: Vec<String> = Vec::new();
    let mut token: Option<String> = None;
    let mut pages = 0;
    loop {
        let page = s
            .list_tasks("one", None, None, Some(2), token.as_deref())
            .unwrap();
        pages += 1;
        assert!(pages <= 4, "paging must terminate");
        let items = page["data"]["tasks"].as_array().unwrap();
        for item in items {
            seen_ids.push(item["id"].as_str().unwrap().to_owned());
        }
        match page["meta"]["next_cursor"].as_str() {
            Some(next) => token = Some(next.to_owned()),
            None => break,
        }
    }
    assert_eq!(pages, 3);
    let mut sorted = seen_ids.clone();
    sorted.sort();
    assert_eq!(seen_ids, sorted, "ascending id order");
    assert_eq!(seen_ids.len(), 5);
    assert_eq!(
        seen_ids.iter().collect::<BTreeSet<_>>().len(),
        5,
        "disjoint pages"
    );
    assert_eq!(seen_ids.iter().map(|_| ()).count(), task_items.len());

    // Default limit (None = 50) returns all five with no cursor.
    let default_page = s.list_tasks("one", None, None, None, None).unwrap();
    assert_eq!(default_page["data"]["tasks"].as_array().unwrap().len(), 5);
    assert_eq!(default_page["meta"]["next_cursor"], Value::Null);

    // Filtered list agrees and binds its cursor.
    let delivered = s
        .list_tasks("one", Some("DELIVERED"), None, Some(1), None)
        .unwrap();
    assert_eq!(delivered["data"]["tasks"][0]["task_key"], "TASK-001");
    let delivered_cursor = delivered["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    let delivered2 = s
        .list_tasks(
            "one",
            Some("DELIVERED"),
            None,
            Some(1),
            Some(&delivered_cursor),
        )
        .unwrap();
    assert_eq!(delivered2["data"]["tasks"][0]["task_key"], "TASK-004");
    assert_eq!(delivered2["meta"]["next_cursor"], Value::Null);
    // Cursor reused with a different filter / path / project -> Validation.
    assert!(matches!(
        s.list_tasks("one", Some("OPEN"), None, Some(1), Some(&delivered_cursor)),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        s.list_specs("one", None, Some(1), Some(&delivered_cursor)),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        s.list_tasks("two", None, None, Some(1), Some(&delivered_cursor)),
        Err(StoreError::Validation)
    ));
    // Tampered cursor -> Validation.
    let mut tampered = delivered_cursor.clone();
    let last = tampered.pop().unwrap();
    tampered.push(if last == 'A' { 'B' } else { 'A' });
    assert!(matches!(
        s.list_tasks("one", Some("DELIVERED"), None, Some(1), Some(&tampered)),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        s.list_tasks("one", None, None, Some(1), Some("not-a-cursor")),
        Err(StoreError::Validation)
    ));
    // Limit bounds.
    for bad in [Some(0), Some(201)] {
        assert!(
            matches!(
                s.list_tasks("one", None, None, bad, None),
                Err(StoreError::Validation)
            ),
            "limit {bad:?}"
        );
        assert!(matches!(
            s.list_specs("one", None, bad, None),
            Err(StoreError::Validation)
        ));
        assert!(matches!(
            s.list_grants("one", None, bad, None),
            Err(StoreError::Validation)
        ));
        assert!(matches!(
            s.list_events("one", None, bad, None),
            Err(StoreError::Validation)
        ));
    }
    // Invalid filter enums -> Validation.
    assert!(matches!(
        s.list_tasks("one", Some("BOGUS"), None, None, None),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        s.list_attention("one", Some("BOGUS"), None, None),
        Err(StoreError::Validation)
    ));

    // Events: since is exclusive; unknown / wrong-project since -> Validation.
    let ev1 = s.list_events("one", None, Some(2), None).unwrap();
    assert_eq!(key_set(&ev1["data"]["events"][0]), keys(EVENT_KEYS));
    let first_two: Vec<String> = ev1["data"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event_id"].as_str().unwrap().to_owned())
        .collect();
    let ev_cursor = ev1["meta"]["next_cursor"].as_str().unwrap().to_owned();
    let ev_next = s
        .list_events("one", None, Some(2), Some(&ev_cursor))
        .unwrap();
    let next_ids: Vec<String> = ev_next["data"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event_id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(next_ids.len(), 2);
    assert!(first_two[1] < next_ids[0], "exclusive ascending pages");
    // since = second event id yields exactly the cursor page's first row.
    let ev_since = s
        .list_events("one", Some(&first_two[1]), Some(1), None)
        .unwrap();
    assert_eq!(ev_since["data"]["events"][0]["event_id"], next_ids[0]);
    let unknown = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    assert!(matches!(
        s.list_events("one", Some(unknown), None, None),
        Err(StoreError::Validation)
    ));
    let two_events = s.list_events("two", None, Some(1), None).unwrap();
    let foreign = two_events["data"]["events"][0]["event_id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(matches!(
        s.list_events("one", Some(&foreign), None, None),
        Err(StoreError::Validation)
    ));

    // --- (d) decoded proof ---------------------------------------------
    let stored_ids: Vec<Value> = serde_json::from_str(&scalar_text(
        &c,
        "SELECT attestation_ids FROM delivery_grants WHERE grant_key='GRT-001'",
    ))
    .unwrap();
    assert_eq!(t1_detail["grant"]["attestation_ids"], json!(stored_ids));
    assert_eq!(stored_ids.len(), 2);
    assert_eq!(t1_detail["grant"]["override_reasons_json"], Value::Null);
    // Independent oracle: stored ULIDs map to ATT-001 / ATT-002.
    let mut att_keys_by_id = Vec::new();
    for id in &stored_ids {
        att_keys_by_id.push(scalar_text(
            &c,
            &format!(
                "SELECT att_key FROM attestations WHERE id='{}'",
                id.as_str().unwrap()
            ),
        ));
    }
    assert_eq!(att_keys_by_id, ["ATT-001", "ATT-002"]);
    // Hashed fields match the stored row exactly.
    let row = c
        .query_row(
            "SELECT id,project_id,task_id,spec_rev_id,artifact_uri,artifact_hash,mode,
             approved_by,prev_hash,grant_hash,issued_at FROM delivery_grants WHERE grant_key='GRT-001'",
            [],
            |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?, "project_id": r.get::<_, String>(1)?,
                    "task_id": r.get::<_, String>(2)?, "spec_rev_id": r.get::<_, String>(3)?,
                    "artifact_uri": r.get::<_, String>(4)?, "artifact_hash": r.get::<_, String>(5)?,
                    "mode": r.get::<_, String>(6)?, "approved_by": r.get::<_, Option<String>>(7)?,
                    "prev_hash": r.get::<_, String>(8)?, "grant_hash": r.get::<_, String>(9)?,
                    "issued_at": r.get::<_, String>(10)?,
                }))
            },
        )
        .unwrap();
    for (field, value) in row.as_object().unwrap() {
        assert_eq!(t1_detail["grant"][field], *value, "hashed field {field}");
    }
    assert_eq!(t1_detail["grant"]["task_key"], "TASK-001");
    assert_eq!(t1_detail["grant"]["spec_key"], "SPEC-001");
    assert_eq!(t1_detail["grant"]["rev"], 1);

    // --- (f) doctor literal fields --------------------------------------
    let doctor = s.doctor().unwrap();
    assert_eq!(
        key_set(&doctor),
        keys(&[
            "grant_chain_ok",
            "outbox",
            "quick_check",
            "schema_version",
            "wal"
        ])
    );
    assert_eq!(
        doctor["schema_version"],
        novalit_store::migrate::MIGRATIONS.last().unwrap().version
    );
    assert_eq!(doctor["quick_check"], "ok");
    assert_eq!(doctor["grant_chain_ok"], true);
    assert_eq!(
        doctor["outbox"],
        json!({"PENDING": 0, "DELIVERING": 0, "SENT": 0, "DEAD": 0})
    );
    assert_eq!(
        key_set(&doctor["wal"]),
        keys(&[
            "freelist_count",
            "journal_mode",
            "page_count",
            "page_size",
            "wal_autocheckpoint",
            "wal_bytes"
        ])
    );
    assert_eq!(doctor["wal"]["journal_mode"], "wal");
    assert!(doctor["wal"]["page_count"].as_i64().unwrap() > 0);
    assert_eq!(doctor["wal"]["wal_autocheckpoint"], 1000);
    assert_eq!(s.health(), json!({"ok": true}));

    // --- read-only guarantee --------------------------------------------
    assert_eq!(db_state(), before, "reads must not mutate the store");

    // --- (e) first broken grant on a fixture copy ------------------------
    drop(c);
    drop(s);
    let copy = _dir.path().join("copy.db");
    std::fs::copy(&path, &copy).unwrap();
    let corrupt = Connection::open(&copy).unwrap();
    corrupt
        .execute_batch(
            "DROP TRIGGER delivery_grants_no_UPDATE;
             UPDATE delivery_grants SET artifact_uri='urn:changed' WHERE grant_key='GRT-001'",
        )
        .unwrap();
    drop(corrupt);
    let copy_store = Store::open(&copy).unwrap();
    let broken = copy_store.doctor().unwrap();
    assert_eq!(broken["grant_chain_ok"], false);
    assert_eq!(broken["first_broken_grant_key"], "GRT-001");
    assert_eq!(broken["first_broken_project"], "one");
    assert_eq!(
        copy_store.verify_grants("one", None).unwrap(),
        Err("GRT-001".into())
    );
    // Original untouched and still ok.
    let original = Store::open(&path).unwrap();
    assert_eq!(original.doctor().unwrap()["grant_chain_ok"], true);
    assert_eq!(original.verify_grants("one", None).unwrap(), Ok(2));

    // Override decoding + doctor outbox counts on their own fixture.
    override_and_outbox_projections();
}

#[test]
fn ac_dlv_015_markdown() {
    let (tx, rx) = mpsc::channel();
    let handle = std::thread::spawn(move || {
        let result = std::panic::catch_unwind(inner);
        tx.send(result).unwrap();
    });
    match rx.recv_timeout(Duration::from_secs(20)) {
        Ok(Ok(())) => {}
        Ok(Err(e)) => std::panic::resume_unwind(e),
        Err(_) => panic!("projections watchdog: exceeded 20s"),
    }
    handle.join().unwrap();
}

#[test]
fn proof_tracks_open_work_records_and_drafts() {
    let (_dir, s, _, _) = fixture();
    let show = || s.show_spec("one", "SPEC-002", None).unwrap();
    assert_eq!(show()["reqs"][0]["proof"], "NO_PROOF");
    s.cancel_task(AUDIT, "one", "TASK-005", "unused", true)
        .unwrap();
    assert_eq!(show()["reqs"][0]["criteria"][0]["proof"], "PROVEN");
    s.draft_spec(AUDIT, "one", "SPEC-002", "next").unwrap();
    assert_eq!(
        show()["approved"],
        json!({"rev":1,"proven":{"done":1,"total":1}})
    );
    assert_eq!(show()["reqs"][0]["criteria"][0]["proof"], "NO_PROOF");
    s.draft_spec(AUDIT, "one", "SPEC-002", "again").unwrap();
    assert_eq!(show()["rev"], 3);
    assert_eq!(show()["revisions"][1]["status"], "SUPERSEDED");
    assert!(
        s.approve_spec(AUDIT, "one", "SPEC-002", 2, true, None)
            .err()
            .unwrap()
            .to_string()
            .contains("revision 3")
    );
    s.approve_spec(AUDIT, "one", "SPEC-002", 3, true, None)
        .unwrap();
    assert_eq!(show()["proven"], json!({"done":1,"total":1}));
}

#[test]
fn proof_page_cost() {
    let (_dir, s, _, _) = fixture();
    let a = AUDIT;
    s.create_project(a, "perf", "Benchmark", None).unwrap();
    for i in 1..=200 {
        let spec = format!("SPEC-{i:03}");
        s.create_spec(a, "perf", "Checkout", "Show total").unwrap();
        s.upsert_requirement(a, "perf", &spec, 1, None, "Total", "Add prices")
            .unwrap();
        s.set_criteria(
            a,
            "perf",
            &format!("REQ-{i:03}"),
            "append",
            &[json!({"kind":"PROOF","description":"Sum"})],
        )
        .unwrap();
        s.approve_spec(a, "perf", &spec, 1, true, None).unwrap();
        let ac = format!("AC-{i:03}");
        let tasks = vec![json!({"title":"Add","ac_keys":[ac]}); 5];
        let keys = s.plan_tasks(a, "perf", &spec, 1, &tasks).unwrap();
        for key in keys.body["data"]["task_keys"].as_array().unwrap() {
            let task = key.as_str().unwrap();
            bind(&s, "perf", task, "urn:test", H1);
            attest(&s, "perf", task, &ac, H1, None);
        }
    }
    let start = std::time::Instant::now();
    let page = s.list_specs("perf", None, Some(200), None).unwrap();
    let elapsed = start.elapsed();
    eprintln!("200 specs, 1000 delivered tasks: {elapsed:?}");
    let rows = page["data"]["specs"].as_array().unwrap();
    assert_eq!(rows.len(), 200);
    assert!(rows.iter().all(|r| r["proven"]["done"] == 1));
    if !cfg!(debug_assertions) {
        assert!(elapsed < Duration::from_millis(100));
    }
}

#[test]
fn ac_133_pass_needs_light_even_with_a_uri() {
    let (_dir, s, db, _) = fixture();
    let key = planned(
        &s,
        "one",
        "SPEC-001",
        1,
        json!({"title":"Review","ac_keys":["AC-001"]}),
    );
    bind(&s, "one", &key, "urn:build", H1);
    let mut body = json!({"ac_key":"AC-001","artifact_hash":H1,"status":"PASS","evidence_uri":"file:///missing"});
    let before = scalar_int(&db, "SELECT count(*) FROM attestations");
    for input in [None, Some(""), Some(" \n\t")] {
        if let Some(text) = input {
            body["light"] = json!({"text":text});
        }
        let err = s
            .attest(AUDIT, "one", &key, &body)
            .err()
            .expect("PASS without light");
        assert!(err.to_string().contains("light"));
    }
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM attestations"), before);
    body.as_object_mut().unwrap().remove("light");
    body["status"] = json!("FAIL");
    assert_eq!(
        s.attest(AUDIT, "one", &key, &body).unwrap().body["data"]["task_state"],
        "OPEN"
    );
}

#[test]
fn ac_131_light_is_immutable_and_checked_even_for_old_results() {
    let (_dir, s, _, path) = fixture();
    let db = Connection::open(path).unwrap();
    let old = s.light("one", "ATT-003").unwrap();
    assert_eq!(old.bytes, b"3 checks passed");
    assert!(s.light("two", "ATT-003").is_err());
    let task = s.show_task("one", "TASK-001").unwrap();
    let info = &task["checks"][0]["result"]["light"];
    assert_eq!(info["kind"], "text");
    assert_eq!(info["size_bytes"], old.bytes.len());
    assert_eq!(
        info["sha256"],
        novalit_core::canonical::sha256_hex(&old.bytes).to_string()
    );
    assert!(!task.to_string().contains("3 checks passed"));
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE payload LIKE '%3 checks passed%'"
        ),
        0
    );
    assert!(db.execute("DELETE FROM result_light", []).is_err());
    let damage = "UPDATE result_light SET content=zeroblob(size_bytes)";
    assert!(db.execute(damage, []).is_err());
    db.execute("DROP TRIGGER result_light_no_UPDATE", [])
        .unwrap();
    db.execute(damage, []).unwrap();
    assert!(
        s.light("one", "ATT-003")
            .unwrap_err()
            .to_string()
            .contains("damaged")
    );
}

#[test]
fn questions_use_the_task_index() {
    let (_dir, _, db, _) = fixture();
    let plan: String = db
        .query_row(
            "EXPLAIN QUERY PLAN SELECT * FROM questions WHERE task_id='t' ORDER BY id",
            [],
            |r| r.get(3),
        )
        .unwrap();
    assert!(plan.contains("questions_by_task"), "{plan}");
}

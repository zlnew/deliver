//! REQ-DLV-001/009/010/014/020, AC-DLV-009 (TASK-008): SQLite bootstrap schema.
//! Expected values below are hand-written literals from 05-data-schema.md.

use novalit_core::types::{ActorSource, AttentionDecision};
use novalit_store::ResolveRequest;
use novalit_store::db::{Connection, Store};
use novalit_store::migrate;
use novalit_store::{Audit, StoreError};
use serde_json::{Value, json};

const H1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const H2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const H3: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const TS: &str = "2026-01-01T00:00:00.000Z";

fn pragma_text(conn: &Connection, name: &str) -> String {
    conn.query_row(&format!("PRAGMA {name}"), [], |r| r.get::<_, String>(0))
        .unwrap_or_else(|e| panic!("PRAGMA {name}: {e}"))
}
fn pragma_int(conn: &Connection, name: &str) -> i64 {
    conn.query_row(&format!("PRAGMA {name}"), [], |r| r.get::<_, i64>(0))
        .unwrap_or_else(|e| panic!("PRAGMA {name}: {e}"))
}
fn scalar_text(conn: &Connection, sql: &str) -> String {
    conn.query_row(sql, [], |r| r.get::<_, String>(0))
        .unwrap_or_else(|e| panic!("{sql}: {e}"))
}
fn scalar_int(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get::<_, i64>(0))
        .unwrap_or_else(|e| panic!("{sql}: {e}"))
}
fn names(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn.prepare(sql).unwrap();
    stmt.query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}
fn exec_ok(conn: &Connection, sql: &str) {
    conn.execute_batch(sql)
        .unwrap_or_else(|e| panic!("expected success for [{sql}]: {e}"));
}
fn exec_err_contains(conn: &Connection, sql: &str, needle: &str) {
    match conn.execute_batch(sql) {
        Ok(()) => panic!("expected failure containing {needle:?} for [{sql}], but it succeeded"),
        Err(e) => assert!(
            e.to_string().contains(needle),
            "error for [{sql}] should contain {needle:?}, got: {e}"
        ),
    }
}

fn assert_pragmas(conn: &Connection, label: &str) {
    assert_eq!(
        pragma_text(conn, "journal_mode"),
        "wal",
        "{label} journal_mode"
    );
    assert_eq!(
        pragma_int(conn, "synchronous"),
        2,
        "{label} synchronous=FULL"
    );
    assert_eq!(pragma_int(conn, "foreign_keys"), 1, "{label} foreign_keys");
    assert_eq!(
        pragma_int(conn, "recursive_triggers"),
        1,
        "{label} recursive_triggers"
    );
    assert_eq!(
        pragma_int(conn, "busy_timeout"),
        5000,
        "{label} busy_timeout"
    );
    assert_eq!(
        pragma_int(conn, "temp_store"),
        2,
        "{label} temp_store=MEMORY"
    );
}

fn version_tuple(v: &str) -> (i64, i64, i64) {
    let mut parts = v.split('.').map(|p| p.parse::<i64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

// REQ-DLV-009 / AC-DLV-009.
#[test]
fn ac_dlv_009_schema() {
    assert_eq!(H1.len(), 64);
    assert_eq!(H2.len(), 64);
    assert_eq!(H3.len(), 64);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("novalit-test.db");

    // --- open, per-connection PRAGMAs, capabilities, quick_check ---
    let store = Store::open(&path).expect("open fresh db");
    {
        let writer = Store::open(&path).unwrap().into_connection().unwrap();
        assert_pragmas(&writer, "writer");
        let ver = scalar_text(&writer, "SELECT sqlite_version()");
        assert!(
            version_tuple(&ver) >= (3, 38, 0),
            "SQLite {ver} must be >= 3.38"
        );
        // FTS5 probe on a temp table.
        exec_ok(
            &writer,
            "CREATE VIRTUAL TABLE temp.probe_fts USING fts5(x);\
             INSERT INTO temp.probe_fts(x) VALUES('hello schema');",
        );
        assert_eq!(
            scalar_int(
                &writer,
                "SELECT count(*) FROM temp.probe_fts WHERE probe_fts MATCH 'schema'",
            ),
            1
        );
        exec_ok(&writer, "DROP TABLE temp.probe_fts;");
        // JSON1 probe.
        assert_eq!(
            scalar_int(
                &writer,
                "SELECT json_valid('{\"a\":1}') AND json_type('{\"a\":1}')='object'"
            ),
            1
        );
        assert_eq!(scalar_text(&writer, "PRAGMA quick_check"), "ok");
    }
    {
        let reader = store.read_connection().expect("reader connection");
        assert_pragmas(&reader, "reader");
        assert_eq!(scalar_text(&reader, "PRAGMA quick_check"), "ok");
    }

    // --- hand-written object lists from 05 sections 4-5 ---
    let expected_tables = [
        "light_metadata",
        "result_light",
        "spec_decisions",
        "task_questions",
        "revision_proposals",
        "questions",
        "artifact_copies",
        "schema_migrations",
        "projects",
        "project_counters",
        "refs",
        "refs_fts",
        "specs",
        "spec_revisions",
        "requirements",
        "requirement_refs",
        "criteria",
        "tasks",
        "task_dependencies",
        "task_criteria",
        "attestations",
        "attention_items",
        "delivery_grants",
        "events",
        "idempotency_keys",
        "webhooks",
        "webhook_outbox",
        "flows",
        "task_steps",
    ];
    let expected_indexes = [
        "questions_by_task",
        "events_submissions",
        "idx_refs_project_created",
        "idx_specs_project_key",
        "idx_spec_revs_spec_status",
        "idx_spec_revs_one_approved",
        "idx_tasks_project_state",
        "idx_tasks_project_risk_state",
        "idx_tasks_spec_rev",
        "idx_task_deps_depends_on",
        "idx_att_task_active",
        "idx_att_task_created",
        "idx_atn_one_open_per_task",
        "idx_atn_project_status",
        "idx_grants_project_issued",
        "idx_events_project_id",
        "idx_outbox_due",
        "one_draft",
        "chain_link",
        "expiry",
        "expired_lease",
        "receipts_page",
        "hook_page",
        "drift",
        "queue_page",
        "refs_page",
        "specs_page",
        "tasks_page",
        "attention_items_page",
        "delivery_grants_page",
        "webhooks_page",
        "one_holder",
        "steps_page",
    ];
    let expected_triggers = [
        "result_light_no_UPDATE",
        "result_light_no_DELETE",
        "spec_decisions_no_UPDATE",
        "spec_decisions_no_DELETE",
        "task_questions_no_UPDATE",
        "task_questions_no_DELETE",
        "finished_task_binding",
        "artifact_copies_binding",
        "artifact_copies_no_UPDATE",
        "artifact_copies_no_DELETE",
        "artifact_copies_unbound",
        "refs_ai",
        "refs_ad",
        "refs_no_UPDATE",
        "refs_no_DELETE",
        "events_no_UPDATE",
        "events_no_DELETE",
        "delivery_grants_no_UPDATE",
        "delivery_grants_no_DELETE",
        "attestations_no_UPDATE",
        "attestations_no_DELETE",
        "task_rebind",
        "receipt_binding",
        "flows_no_UPDATE",
        "flows_no_DELETE",
        "flags_unbound",
        "steps_ended",
        "steps_no_DELETE",
    ];

    // --- seed a minimal valid chain (FKs + receipt binding satisfied) ---
    let writer = Store::open(&path).unwrap().into_connection().unwrap();
    for name in expected_tables {
        assert!(
            names(
                &writer,
                "SELECT name FROM sqlite_master WHERE type IN ('table','view')",
            )
            .iter()
            .any(|n| n == name),
            "missing table {name}"
        );
    }
    for name in expected_indexes {
        assert!(
            names(&writer, "SELECT name FROM sqlite_master WHERE type='index'")
                .iter()
                .any(|n| n == name),
            "missing index {name}"
        );
    }
    for name in expected_triggers {
        assert!(
            names(
                &writer,
                "SELECT name FROM sqlite_master WHERE type='trigger'"
            )
            .iter()
            .any(|n| n == name),
            "missing trigger {name}"
        );
    }
    assert_eq!(
        scalar_int(
            &writer,
            "SELECT count(*) FROM schema_migrations WHERE version=1"
        ),
        1
    );

    exec_ok(
        &writer,
        &format!(
            "INSERT INTO projects(id,slug,name,created_at) VALUES\
             ('proj1id','alpha','Alpha','{TS}'),('proj2id','beta','Beta','{TS}');\
             INSERT INTO refs(id,project_id,ref_key,title,version,sha256,created_by,created_at) VALUES\
             ('ref1id','proj1id','REF-001','Alpha ref','1','{H3}','tester','{TS}');\
             INSERT INTO specs(id,project_id,spec_key,title,created_at) VALUES\
             ('spec1id','proj1id','SPEC-001','Spec one','{TS}');\
             INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at) VALUES\
             ('rev1id','proj1id','spec1id',1,'APPROVED','body','{H3}','tester','{TS}');\
             INSERT INTO requirements(id,project_id,spec_rev_id,lineage_id,req_key,title,body,content_hash,created_at) VALUES\
             ('req1id','proj1id','rev1id','lin-req-1','REQ-001','Req one','Body','{H3}','{TS}'),\
             ('req2id','proj1id','rev1id','lin-req-2','REQ-002','Req two','Body','{H3}','{TS}');\
             INSERT INTO criteria(id,project_id,requirement_id,lineage_id,ac_key,kind,description,threshold,created_at) VALUES\
             ('ac1id','proj1id','req1id','lin-ac-1','AC-001','DETERMINISTIC','det check',NULL,'{TS}'),\
             ('ac2id','proj1id','req1id','lin-ac-2','AC-002','EVAL','eval check',0.5,'{TS}');\
             INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,artifact_hash,created_at,updated_at) VALUES\
             ('task1id','proj1id','TASK-001','spec1id','rev1id','Task one','low','SUBMITTED','{H1}','{TS}','{TS}'),\
             ('task2id','proj1id','TASK-002','spec1id','rev1id','Task two','low','DRAFT',NULL,'{TS}','{TS}'),\
             ('task3id','proj1id','TASK-003','spec1id','rev1id','Task three','low','SUBMITTED','{H1}','{TS}','{TS}');\
             INSERT INTO task_criteria(task_id,criterion_id) VALUES\
             ('task1id','ac1id'),('task1id','ac2id'),('task2id','ac1id');\
             INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES\
             ('att1id','proj1id','ATT-001','task1id','ac1id','{H1}','PASS','verifier','cli','{TS}'),\
             ('att2id','proj1id','ATT-002','task1id','ac2id','{H1}','PASS','verifier','cli','{TS}');\
             INSERT INTO delivery_grants(id,project_id,grant_key,task_id,spec_rev_id,artifact_uri,artifact_hash,attestation_ids,mode,prev_hash,grant_hash,issued_at) VALUES\
             ('grt1id','proj1id','GRT-001','task3id','rev1id','file:x','{H1}','[\"att1id\"]','AUTO','GENESIS','{H3}','{TS}');\
             INSERT INTO events(id,project_id,type,entity_key,actor,source,payload,created_at) VALUES\
             ('evt1id','proj1id','project.created','TASK-001','tester','cli','{{}}','{TS}');"
        ),
    );

    // --- uniqueness violations (specific messages) ---
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO projects(id,slug,name,created_at) VALUES('proj3id','alpha','Dup','{TS}')"
        ),
        "UNIQUE constraint failed: projects.slug",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO specs(id,project_id,spec_key,title,created_at) VALUES('spec2id','proj1id','SPEC-001','Dup','{TS}')"
        ),
        "UNIQUE constraint failed: specs.project_id, specs.spec_key",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO refs(id,project_id,ref_key,title,version,sha256,created_by,created_at) VALUES('ref2id','proj1id','REF-001','Dup','1','{H2}','t','{TS}')"
        ),
        "UNIQUE constraint failed: refs.project_id, refs.ref_key",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO refs(id,project_id,ref_key,title,version,sha256,created_by,created_at) VALUES('ref3id','proj1id','REF-002','Dup','1','{H3}','t','{TS}')"
        ),
        "UNIQUE constraint failed: refs.project_id, refs.sha256",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO requirements(id,project_id,spec_rev_id,lineage_id,req_key,title,body,content_hash,created_at) VALUES('req3id','proj1id','rev1id','lin-req-3','REQ-001','Dup','B','{H3}','{TS}')"
        ),
        "UNIQUE constraint failed: requirements.project_id, requirements.req_key",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO criteria(id,project_id,requirement_id,lineage_id,ac_key,kind,description,created_at) VALUES('ac3id','proj1id','req2id','lin-ac-3','AC-001','DETERMINISTIC','dup','{TS}')"
        ),
        "UNIQUE constraint failed: criteria.project_id, criteria.ac_key",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,created_at,updated_at) VALUES('task9id','proj1id','TASK-001','spec1id','rev1id','Dup','low','DRAFT','{TS}','{TS}')"
        ),
        "UNIQUE constraint failed: tasks.project_id, tasks.task_key",
    );
    // one APPROVED per spec (partial unique index)
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at) VALUES('rev2id','proj1id','spec1id',2,'APPROVED','b2','{H3}','t','{TS}')"
        ),
        "UNIQUE constraint failed: spec_revisions.spec_id",
    );
    // one DRAFT per spec (partial unique index); rev2id-as-DRAFT survives for repin below.
    exec_ok(
        &writer,
        &format!(
            "INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at) VALUES('rev2id','proj1id','spec1id',2,'DRAFT','b2','{H3}','t','{TS}')"
        ),
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at) VALUES('rev3id','proj1id','spec1id',3,'DRAFT','b3','{H3}','t','{TS}')"
        ),
        "UNIQUE constraint failed: spec_revisions.spec_id",
    );
    // one active attestation per (task, criterion)
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES('att9id','proj1id','ATT-009','task1id','ac1id','{H1}','PASS','v','cli','{TS}')"
        ),
        "UNIQUE constraint failed: attestations.task_id, attestations.criterion_id",
    );
    // duplicate att_key with an otherwise-free criterion slot (ac2 slot taken by att2,
    // so void att2 by hand is not done yet; use a fresh bound slot via task3)
    exec_ok(
        &writer,
        "INSERT INTO task_criteria(task_id,criterion_id) VALUES('task3id','ac1id')",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES('att8id','proj1id','ATT-001','task3id','ac1id','{H1}','PASS','v','cli','{TS}')"
        ),
        "UNIQUE constraint failed: attestations.project_id, attestations.att_key",
    );
    // one OPEN attention per task + duplicate atn_key on a different task
    exec_ok(
        &writer,
        &format!(
            "INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,created_at) VALUES('atn1id','proj1id','ATN-001','task1id','[{{\"code\":\"SPEC_DRIFT\"}}]','OPEN','{TS}')"
        ),
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,created_at) VALUES('atn2id','proj1id','ATN-002','task1id','[{{\"code\":\"SPEC_DRIFT\"}}]','OPEN','{TS}')"
        ),
        "UNIQUE constraint failed: attention_items.task_id",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,created_at) VALUES('atn3id','proj1id','ATN-001','task2id','[{{\"code\":\"SPEC_DRIFT\"}}]','OPEN','{TS}')"
        ),
        "UNIQUE constraint failed: attention_items.project_id, attention_items.atn_key",
    );
    // one grant per task; duplicate grant_key; chain_link same prev_hash
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO delivery_grants(id,project_id,grant_key,task_id,spec_rev_id,artifact_uri,artifact_hash,attestation_ids,mode,prev_hash,grant_hash,issued_at) VALUES('grt2id','proj1id','GRT-002','task3id','rev1id','file:y','{H1}','[]','AUTO','prevother','{H2}','{TS}')"
        ),
        "UNIQUE constraint failed: delivery_grants.task_id",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO delivery_grants(id,project_id,grant_key,task_id,spec_rev_id,artifact_uri,artifact_hash,attestation_ids,mode,prev_hash,grant_hash,issued_at) VALUES('grt3id','proj1id','GRT-001','task1id','rev1id','file:y','{H1}','[]','AUTO','prevother2','{H2}','{TS}')"
        ),
        "UNIQUE constraint failed: delivery_grants.project_id, delivery_grants.grant_key",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO delivery_grants(id,project_id,grant_key,task_id,spec_rev_id,artifact_uri,artifact_hash,attestation_ids,mode,prev_hash,grant_hash,issued_at) VALUES('grt4id','proj1id','GRT-004','task1id','rev1id','file:y','{H1}','[]','AUTO','GENESIS','{H2}','{TS}')"
        ),
        "UNIQUE constraint failed: delivery_grants.project_id, delivery_grants.prev_hash",
    );

    // --- receipt binding (specific trigger text) ---
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES('attb1','proj1id','ATT-101','task1id','ac1id','{H2}','PASS','v','cli','{TS}')"
        ),
        "binding",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES('attb2','proj1id','ATT-102','task2id','ac1id','{H1}','PASS','v','cli','{TS}')"
        ),
        "binding",
    );
    exec_err_contains(
        &writer,
        &format!(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES('attb3','proj1id','ATT-103','task3id','ac2id','{H1}','PASS','v','cli','{TS}')"
        ),
        "binding",
    );

    // --- immutable refs / events / grants ---
    exec_err_contains(
        &writer,
        "UPDATE refs SET title='x' WHERE id='ref1id'",
        "immutable",
    );
    exec_err_contains(&writer, "DELETE FROM refs WHERE id='ref1id'", "immutable");
    exec_err_contains(
        &writer,
        "UPDATE events SET type='x' WHERE id='evt1id'",
        "immutable",
    );
    exec_err_contains(&writer, "DELETE FROM events WHERE id='evt1id'", "immutable");
    exec_err_contains(
        &writer,
        "UPDATE delivery_grants SET mode='HUMAN_APPROVED' WHERE id='grt1id'",
        "immutable",
    );
    exec_err_contains(
        &writer,
        "DELETE FROM delivery_grants WHERE id='grt1id'",
        "immutable",
    );

    // --- attestation immutability + void-once ---
    exec_err_contains(
        &writer,
        "DELETE FROM attestations WHERE id='att1id'",
        "immutable",
    );
    exec_err_contains(
        &writer,
        "UPDATE attestations SET status='FAIL' WHERE id='att1id'",
        "immutable",
    );
    exec_err_contains(
        &writer,
        "UPDATE attestations SET voided_at='2026-01-02T00:00:00.000Z' WHERE id='att2id'",
        "immutable",
    );
    exec_ok(
        &writer,
        "UPDATE attestations SET voided_at='2026-01-02T00:00:00.000Z', void_reason='SUPERSEDED' WHERE id='att1id'",
    );
    assert_eq!(
        scalar_text(
            &writer,
            "SELECT void_reason FROM attestations WHERE id='att1id'"
        ),
        "SUPERSEDED"
    );
    exec_err_contains(
        &writer,
        "UPDATE attestations SET voided_at='2026-01-03T00:00:00.000Z', void_reason='AGAIN' WHERE id='att1id'",
        "immutable",
    );

    // --- task rebind voids active proof (artifact hash) ---
    exec_ok(
        &writer,
        &format!("UPDATE tasks SET artifact_hash='{H2}' WHERE id='task1id'"),
    );
    assert_eq!(
        scalar_text(
            &writer,
            "SELECT void_reason FROM attestations WHERE id='att2id'"
        ),
        "ARTIFACT_HASH_CHANGED"
    );
    assert_eq!(
        scalar_text(
            &writer,
            "SELECT void_reason FROM attestations WHERE id='att1id'"
        ),
        "SUPERSEDED"
    );
    // same-hash submission does not void new active proof
    exec_ok(
        &writer,
        &format!(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at) VALUES('att3id','proj1id','ATT-003','task1id','ac2id','{H2}','PASS','v','cli','{TS}')"
        ),
    );
    exec_ok(
        &writer,
        &format!("UPDATE tasks SET artifact_hash='{H2}' WHERE id='task1id'"),
    );
    assert_eq!(
        scalar_int(
            &writer,
            "SELECT count(*) FROM attestations WHERE id='att3id' AND voided_at IS NULL"
        ),
        1
    );
    // spec_rev rebind voids with REPIN_SPEC
    exec_ok(
        &writer,
        "UPDATE tasks SET spec_rev_id='rev2id' WHERE id='task1id'",
    );
    assert_eq!(
        scalar_text(
            &writer,
            "SELECT void_reason FROM attestations WHERE id='att3id'"
        ),
        "REPIN_SPEC"
    );

    // --- interrupted migration: no partial schema, no bookkeeping row ---
    drop(writer);
    {
        let mut w = Store::open(&path).unwrap().into_connection().unwrap();
        let err = migrate::apply_migration(
            &mut w,
            999,
            "CREATE TABLE partial_probe(x); INSERT INTO no_such_table_xyz VALUES(1);",
        )
        .expect_err("failing migration step must error");
        assert!(
            err.to_string().contains("no such table"),
            "interrupted migration error should name missing table, got: {err}"
        );
        assert_eq!(
            scalar_int(
                &w,
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='partial_probe'",
            ),
            0
        );
        assert_eq!(
            scalar_int(
                &w,
                "SELECT count(*) FROM schema_migrations WHERE version=999"
            ),
            0
        );
    }
    drop(store);

    // --- repeat / reopen ---
    let store = Store::open(&path).expect("repeat open is idempotent");
    {
        let w = Store::open(&path).unwrap().into_connection().unwrap();
        assert_eq!(
            scalar_int(&w, "SELECT count(*) FROM schema_migrations WHERE version=1"),
            1
        );
        assert_eq!(scalar_int(&w, "SELECT count(*) FROM projects"), 2);
        let r = store.read_connection().unwrap();
        assert_pragmas(&r, "reader-after-reopen");
        assert_eq!(scalar_text(&r, "PRAGMA quick_check"), "ok");
    }
    drop(store);

    // --- checksum mismatch refused (separate db) ---
    let dir2 = tempfile::tempdir().unwrap();
    let path2 = dir2.path().join("checksum.db");
    {
        let w = Store::open(&path2).unwrap().into_connection().unwrap();
        exec_ok(
            &w,
            "UPDATE schema_migrations SET checksum='0000000000000000000000000000000000000000000000000000000000000000' WHERE version=1",
        );
    }
    let err = match Store::open(&path2) {
        Ok(_) => panic!("checksum mismatch must be refused"),
        Err(e) => e,
    };
    assert!(
        err.to_string().contains("checksum"),
        "expected checksum refusal, got: {err}"
    );

    // --- newer recorded version refused (separate db) ---
    let dir3 = tempfile::tempdir().unwrap();
    let path3 = dir3.path().join("newer.db");
    {
        let w = Store::open(&path3).unwrap().into_connection().unwrap();
        exec_ok(
            &w,
            "INSERT INTO schema_migrations(version,applied_at,checksum) VALUES(999,'2026-01-01T00:00:00.000Z','abc')",
        );
    }
    let err = match Store::open(&path3) {
        Ok(_) => panic!("newer version must be refused"),
        Err(e) => e,
    };
    assert!(
        err.to_string().contains("newer") && err.to_string().contains("999"),
        "expected newer-version refusal naming 999, got: {err}"
    );
}

const REF_AUDIT: Audit<'static> = Audit {
    actor: "alice",
    source: ActorSource::Cli,
    key: None,
};

#[test]
fn ac_dlv_004_remove() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("draft.db");
    assert!(path.starts_with(dir.path()) && !path.exists());
    let store = Store::open(&path)
        .unwrap()
        .with_clock(|| time::OffsetDateTime::UNIX_EPOCH);
    let a = REF_AUDIT;
    store.create_project(a, "one", "One", None).unwrap();
    let created = store.create_spec(a, "one", "Intent", "first");
    assert!(created.is_ok(), "expected first draft: {created:?}");
    assert_eq!(
        created.unwrap().body["data"],
        json!({"spec_key":"SPEC-001","rev":1,"status":"DRAFT"})
    );

    let db = Connection::open(&path).unwrap();
    exec_ok(&db, "PRAGMA foreign_keys=ON");
    let show = |rev| store.show_spec("one", "SPEC-001", rev).unwrap();
    let upsert = |rev, key| store.upsert_requirement(a, "one", "SPEC-001", rev, key, "R", "B");
    upsert(1, None).unwrap();
    // Python hashlib.sha256 of compact ASCII JSON ["R","B",[],[]].
    assert_eq!(
        show(None)["reqs"][0]["content_hash"],
        "d3cf6eb9e1817dee7409bba5454a28fe7ecaf28bd03728d493ceab0a73dd9740"
    );
    store.create_project(a, "two", "Two", None).unwrap();
    upsert(1, Some("REQ-001")).unwrap();
    let kinds = [
        json!({"kind":"PROOF","description":"spec"}),
        json!({"kind":"PROOF","description":"test"}),
        json!({"kind":"PROOF","description":"eval"}),
        json!({"kind":"HUMAN","description":"review"}),
    ];
    let set = |key, mode, items: &[Value]| store.set_criteria(a, "one", key, mode, items);
    set("REQ-001", "append", &kinds).unwrap();
    let first = show(None);
    let req = &first["reqs"][0];
    assert_eq!(req["id"], req["lineage_id"]);
    assert_eq!(req["req_key"], "REQ-001");
    assert_eq!(req["criteria"].as_array().unwrap().len(), 4);
    let events = || scalar_int(&db, "SELECT count(*) FROM events");
    for status in ["APPROVED", "SUPERSEDED"] {
        exec_ok(
            &db,
            &format!("UPDATE spec_revisions SET status='{status}' WHERE rev=1"),
        );
        let before = show(Some(1));
        let count = events();
        for result in [
            upsert(1, None),
            upsert(1, Some("REQ-001")),
            set("REQ-001", "append", &kinds),
            set("REQ-001", "replace", &kinds),
            store.remove_requirement(a, "one", "SPEC-001", 1, "REQ-001", true),
        ] {
            assert!(
                matches!(result, Err(StoreError::InvalidTransition)),
                "{status}: {result:?}"
            );
        }
        assert_eq!(events(), count);
        assert_eq!(show(Some(1)), before);
        if status == "APPROVED" {
            // A live historical pin makes the no-drift assertion non-vacuous.
            exec_ok(&db,"INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,created_at,updated_at)
                SELECT '00000000000000000000000003',project_id,'TASK-001',spec_id,id,'Pinned','low','READY',created_at,created_at
                FROM spec_revisions WHERE rev=1;
                INSERT INTO task_criteria(task_id,criterion_id)
                SELECT '00000000000000000000000003',id FROM criteria WHERE ac_key='AC-001'");
            store.draft_spec(a, "one", "SPEC-001", "next").unwrap();
        }
    }
    let copied = show(None);
    assert_eq!(copied["rev"], 2);
    assert_eq!(copied["content"], "next");
    let copy = &copied["reqs"][0];
    assert_eq!(copy["req_key"], "REQ-002");
    assert_ne!(copy["id"], req["id"]);
    for field in ["lineage_id", "content_hash", "title", "body"] {
        assert_eq!(copy[field], req[field]);
    }
    assert_eq!(copy["criteria"].as_array().unwrap().len(), 4);
    for (i, (old, new)) in [
        ("AC-001", "AC-005"),
        ("AC-002", "AC-006"),
        ("AC-003", "AC-007"),
        ("AC-004", "AC-008"),
    ]
    .into_iter()
    .enumerate()
    {
        let original = &req["criteria"][i];
        let cloned = &copy["criteria"][i];
        assert_eq!(original["ac_key"], old);
        assert_eq!(cloned["ac_key"], new);
        assert_eq!(original["id"], original["lineage_id"]);
        assert_eq!(cloned["lineage_id"], original["id"]);
        assert_ne!(cloned["id"], original["id"]);
        for (field, value) in kinds[i].as_object().unwrap() {
            assert_eq!(&original[field], value);
            assert_eq!(&cloned[field], value);
        }
    }
    assert!(matches!(
        upsert(2, Some("REQ-001")),
        Err(StoreError::NotFound)
    ));
    let remove = |confirm| {
        store.remove_requirement(
            Audit {
                key: Some("remove"),
                ..a
            },
            "one",
            "SPEC-001",
            2,
            "REQ-002",
            confirm,
        )
    };
    let count = events();
    assert!(matches!(remove(false), Err(StoreError::ConfirmRequired)));
    assert_eq!(show(None), copied);
    exec_ok(
        &db,
        "CREATE TRIGGER interrupt BEFORE DELETE ON requirements
       WHEN NOT EXISTS(SELECT 1 FROM criteria WHERE requirement_id=OLD.id)
        AND NOT EXISTS(SELECT 1 FROM requirement_refs WHERE requirement_id=OLD.id)
       BEGIN SELECT RAISE(ABORT,'children deleted'); END",
    );
    assert!(
        remove(true)
            .unwrap_err()
            .to_string()
            .contains("children deleted")
    );
    assert_eq!(show(None), copied);
    assert_eq!(events(), count);
    exec_ok(&db, "DROP TRIGGER interrupt");
    let removed = remove(true).unwrap();
    assert_eq!(
        removed.body["data"],
        json!({"spec_key":"SPEC-001","rev":2,"removed_req_key":"REQ-002"})
    );
    assert!(remove(true).unwrap().replayed);
    assert_eq!(events(), count + 1);
    assert_eq!(
        scalar_text(
            &db,
            "SELECT type||':'||json_extract(payload,'$.removed_req_key') FROM events ORDER BY id DESC LIMIT 1"
        ),
        "spec.updated:REQ-002"
    );
    assert_eq!(show(None)["reqs"], json!([]));
    // Python hashlib.sha256 of ["next",[]].
    assert_eq!(
        show(None)["content_hash"],
        "da1654634f2f999e09af15f469e1a58dc6a036c938a8a7d80c902eefe8351cf4"
    );
    assert_eq!(show(Some(1))["reqs"], first["reqs"]);
    assert_eq!(
        scalar_text(&db, "SELECT state FROM tasks WHERE task_key='TASK-001'"),
        "READY"
    );
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM criteria"), 4);
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM requirement_refs"), 0);
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM attention_items"), 0);
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM tasks WHERE spec_drift_flag=1 OR spec_drift_rev IS NOT NULL"
        ),
        0
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='spec.drift_detected'"
        ),
        0
    );
}

#[test]
fn draft_replace_preserves_lineage_and_hashes_parsed_rules() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("replace.db");
    assert!(path.starts_with(dir.path()) && !path.exists());
    let store = Store::open(&path).unwrap();
    let a = REF_AUDIT;
    store.create_project(a, "one", "One", None).unwrap();
    store.create_spec(a, "one", "Spec", "content").unwrap();
    let db = Connection::open(&path).unwrap();
    exec_ok(&db,"PRAGMA foreign_keys=ON;
        INSERT INTO refs(id,project_id,ref_key,title,version,sha256,created_by,created_at)
        SELECT '00000000000000000000000001',id,'REF-001','Local','1',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','alice',created_at FROM projects");
    store
        .upsert_requirement(a, "one", "SPEC-001", 1, None, "R", "B")
        .unwrap();
    let set = |mode, items: &[Value]| store.set_criteria(a, "one", "REQ-001", mode, items);
    let item = json!({"kind":"PROOF","description":"first"});
    set(
        "append",
        &[item, json!({"kind":"HUMAN","description":"other"})],
    )
    .unwrap();
    exec_ok(
        &db,
        "UPDATE criteria SET lineage_id='00000000000000000000000002' WHERE ac_key='AC-001'",
    );
    let edit = json!({"ac_key":"AC-001","kind":"PROOF","description":"eval"});
    assert!(matches!(
        set("append", std::slice::from_ref(&edit)),
        Err(StoreError::Validation)
    ));
    set("replace", &[edit]).unwrap();
    exec_ok(
        &db,
        r#"INSERT INTO requirement_refs SELECT requirements.id,refs.id FROM requirements,refs; UPDATE criteria SET kind='EVAL',threshold=0.8,borderline_min=0.6,rule_json='{"z":1,"a":true}' WHERE ac_key='AC-001'"#,
    );
    store
        .upsert_requirement(a, "one", "SPEC-001", 1, Some("REQ-001"), "R", "B")
        .unwrap();
    let tree = store.show_spec("one", "SPEC-001", None).unwrap();
    let r = &tree["reqs"][0];
    assert_eq!(r["criteria"].as_array().unwrap().len(), 1);
    assert_eq!(r["criteria"][0]["lineage_id"], "00000000000000000000000002");
    // Python json.dumps(sort_keys=True,separators=(',',':')) + hashlib.sha256;
    // ["R","B",[ref id],[[lineage,"EVAL","eval",0.8,0.6,{"a":true,"z":1}]]].
    assert_eq!(
        r["content_hash"],
        "def56b3ff86c16ef6ae693038c4aaea5beec8d0dc5b1c498a1aea825e85d5303"
    );
}

#[test]
fn ac_dlv_005_skipped_revisions() {
    use novalit_core::types::AttentionDecision::*;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("approval.db");
    assert!(!path.exists());
    let store = Store::open(&path).unwrap();
    let db = Connection::open(&path).unwrap();
    exec_ok(&db, "PRAGMA foreign_keys=ON");
    let a = REF_AUDIT;
    let spec = "SPEC-001";
    store.create_project(a, "one", "One", None).unwrap();
    store.create_spec(a, "one", "Intent", "same").unwrap();
    let approve = |rev, yes| store.approve_spec(a, "one", spec, rev, yes, None);
    assert!(matches!(
        approve(1, false),
        Err(StoreError::ConfirmRequired)
    ));
    assert!(matches!(approve(1, true), Err(StoreError::Validation)));
    for key in ["REQ-001", "REQ-002", "REQ-003", "REQ-004"] {
        store
            .upsert_requirement(a, "one", spec, 1, None, "R", "B")
            .unwrap();
        store
            .set_criteria(
                a,
                "one",
                key,
                "append",
                &[json!({"kind":"PROOF","description":"test"})],
            )
            .unwrap();
    }
    let keyed = || {
        store
            .approve_spec(
                Audit {
                    key: Some("approve"),
                    ..a
                },
                "one",
                spec,
                1,
                true,
                Some("ok"),
            )
            .unwrap()
    };
    assert_eq!(
        keyed().body["data"],
        json!({"spec_key":"SPEC-001","rev":1,"status":"APPROVED","drifted_tasks":[]})
    );
    assert!(keyed().replayed);
    assert!(matches!(
        approve(1, true),
        Err(StoreError::InvalidTransition)
    ));
    assert!(matches!(
        store.remove_requirement(a, "one", spec, 1, "REQ-001", true),
        Err(StoreError::InvalidTransition)
    ));

    for (n, (state, ac)) in [
        ("DRAFT", "AC-001"),
        ("READY", "AC-002"),
        ("DISPATCHED", "AC-003"),
        ("IN_PROGRESS", "AC-004"),
        ("SUBMITTED", "AC-001"),
        ("EVALUATING", "AC-002"),
        ("SUBMITTED", "AC-003"),
        ("DELIVERED", "AC-001"),
        ("REJECTED", "AC-002"),
        ("CANCELED", "AC-003"),
    ]
    .iter()
    .enumerate()
    {
        let key = format!("TASK-{:03}", n + 1);
        db.execute("INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,created_at,updated_at)
         SELECT ?1,project_id,?1,spec_id,id,'title','low',?2,'then','then' FROM spec_revisions WHERE rev=1", [&key,*state]).unwrap();
        db.execute(
            "INSERT INTO task_criteria SELECT ?,id FROM criteria WHERE ac_key=?",
            [&key, *ac],
        )
        .unwrap();
    }
    exec_ok(&db,"INSERT INTO task_criteria SELECT 'TASK-007',id FROM criteria WHERE ac_key='AC-002';
    UPDATE tasks SET claimed_by='agent',artifact_uri='file:out',artifact_hash=printf('%064d',1) WHERE task_key='TASK-007';
    INSERT INTO artifact_copies SELECT id,project_id,artifact_hash,'copy','then' FROM tasks WHERE task_key='TASK-007';
    INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at)
    SELECT 'proof',t.project_id,'ATT-001',t.id,c.id,t.artifact_hash,'PASS','agent','cli','then'
    FROM tasks t, criteria c WHERE t.task_key='TASK-007' AND c.ac_key='AC-002';
    UPDATE tasks SET state='NEEDS_ATTENTION',ambiguity_flag=1,ambiguity_note='unclear' WHERE task_key='TASK-007';
    INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,created_at)
    SELECT '00000000000000000000000001',project_id,'ATN-100',id,'[{\"code\":\"AMBIGUITY_FLAGGED\",\"detail\":\"unclear\"}]','OPEN','then' FROM tasks WHERE task_key='TASK-007';
    INSERT INTO webhooks SELECT 'hook',id,'WH-001','https://example.invalid','[\"*\"]','env:HOOK',1,'then' FROM projects");
    let terminal = || {
        let mut stmt=db.prepare("SELECT t.*,tc.criterion_id FROM tasks t JOIN task_criteria tc ON tc.task_id=t.id WHERE t.task_key IN ('TASK-008','TASK-009','TASK-010') ORDER BY t.id").unwrap();
        stmt.query_map([], |r| {
            (0..r.as_ref().column_count())
                .map(|i| r.get::<_, rusqlite::types::Value>(i))
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
    };
    let history = terminal();
    let draft = |content| store.draft_spec(a, "one", spec, content).unwrap();
    draft("same");
    assert_eq!(
        approve(2, true).unwrap().body["data"]["drifted_tasks"],
        json!([])
    );
    draft("same");
    store
        .upsert_requirement(a, "one", spec, 3, Some("REQ-009"), "R", "B")
        .unwrap();
    exec_ok(
        &db,
        "INSERT INTO refs(id,project_id,ref_key,title,version,sha256,created_by,created_at) SELECT '00000000000000000000000001',id,'REF-001','Local','1','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','alice',created_at FROM projects; INSERT INTO requirement_refs SELECT requirements.id,refs.id FROM requirements,refs WHERE req_key='REQ-009'",
    );
    store
        .set_criteria(
            a,
            "one",
            "REQ-010",
            "replace",
            &[json!({"ac_key":"AC-010","kind":"PROOF","description":"changed"})],
        )
        .unwrap();
    store
        .remove_requirement(a, "one", spec, 3, "REQ-011", true)
        .unwrap();
    let changed = json!([
        "TASK-001", "TASK-002", "TASK-003", "TASK-005", "TASK-006", "TASK-007"
    ]);
    assert_eq!(
        approve(3, true).unwrap().body["data"]["drifted_tasks"],
        changed
    );
    draft("same");
    // Restore the old refs, deliberately leaving the copied draft hash stale.
    exec_ok(
        &db,
        "DELETE FROM requirement_refs WHERE requirement_id=(SELECT id FROM requirements WHERE req_key='REQ-013')",
    );
    store
        .set_criteria(
            a,
            "one",
            "REQ-014",
            "replace",
            &[json!({"ac_key":"AC-014","kind":"PROOF","description":"test"})],
        )
        .unwrap();
    assert_eq!(
        approve(4, true).unwrap().body["data"]["drifted_tasks"],
        changed
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM tasks t JOIN spec_revisions v ON t.spec_rev_id=v.id WHERE v.rev=1 AND v.status='SUPERSEDED' AND t.task_key='TASK-004' AND t.state='IN_PROGRESS' AND t.updated_at='then' AND spec_drift_flag=0"
        ),
        1
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT a.content_hash=b.content_hash FROM spec_revisions a,spec_revisions b WHERE a.rev=1 AND b.rev=4"
        ),
        0
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT a.content_hash=b.content_hash FROM requirements a,requirements b WHERE a.req_key='REQ-001' AND b.req_key='REQ-013'"
        ),
        1
    );
    draft("changed prose");
    // Interrupt fanout after tasks and attention have been updated.
    exec_ok(
        &db,
        "CREATE TRIGGER fail_approval BEFORE INSERT ON webhook_outbox
        WHEN (SELECT type FROM events WHERE id=NEW.event_id)='spec.approved'
        BEGIN SELECT RAISE(ABORT,'stop'); END",
    );
    assert!(matches!(approve(5, true), Err(StoreError::Sqlite(_))));
    assert_eq!(
        scalar_int(
            &db,
            "SELECT rev FROM spec_revisions WHERE status='APPROVED'"
        ),
        4
    );
    assert_eq!(
        scalar_int(&db, "SELECT count(*) FROM tasks WHERE spec_drift_rev=5"),
        0
    );
    exec_ok(&db, "DROP TRIGGER fail_approval");
    assert_eq!(
        approve(5, true).unwrap().body["data"]["drifted_tasks"],
        json!([
            "TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005", "TASK-006", "TASK-007"
        ])
    );
    assert_eq!(terminal(), history);
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM tasks WHERE state='NEEDS_ATTENTION' AND spec_drift_flag=1 AND spec_drift_rev=5"
        ),
        7
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM attention_items WHERE status='OPEN'"
        ),
        7
    );
    let reasons = || {
        serde_json::from_str::<Value>(&scalar_text(
            &db,
            "SELECT reasons_json FROM attention_items WHERE atn_key='ATN-100'",
        ))
        .unwrap()
    };
    let expected = json!([{"code":"SPEC_DRIFT","detail":"SPEC-001 revision 5"},{"code":"AMBIGUITY_FLAGGED","detail":"unclear"}]);
    assert_eq!(reasons(), expected);
    let resolve = |d, yes, rev, keys: Option<&[&str]>| {
        store.resolve_drift(a, "one", "ATN-100", d, yes, rev, keys, None)
    };
    let keys = Some(&["AC-017", "AC-018"][..]);
    assert!(matches!(
        resolve(RepinSpec, false, Some(5), keys),
        Err(StoreError::ConfirmRequired)
    ));
    assert!(matches!(
        resolve(Approve, true, None, None),
        Err(StoreError::InvalidTransition)
    ));
    for (rev, bad) in [
        (4, keys),
        (5, Some(&["AC-017"][..])),
        (5, Some(&["AC-017", "AC-017"][..])),
        (5, Some(&["AC-017", "AC-002"][..])),
    ] {
        assert!(matches!(
            resolve(RepinSpec, true, Some(rev), bad),
            Err(StoreError::Validation)
        ));
    }
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM attestations WHERE voided_at IS NULL"
        ),
        1
    );
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM artifact_copies"), 1);
    assert_eq!(
        resolve(RepinSpec, true, Some(5), keys).unwrap().body["data"]["task_state"],
        "OPEN"
    );
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM artifact_copies"), 0);
    assert!(matches!(
        resolve(Cancel, true, None, None),
        Err(StoreError::Conflict)
    ));
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM tasks t JOIN spec_revisions v ON v.id=t.spec_rev_id WHERE task_key='TASK-007' AND v.rev=5 AND state='DRAFT' AND spec_drift_flag=0 AND spec_drift_rev IS NULL AND claimed_by IS NULL AND artifact_hash IS NULL AND artifact_uri IS NULL AND ambiguity_flag=1 AND ambiguity_note='unclear'"
        ),
        1
    );
    assert_eq!(
        names(
            &db,
            "SELECT ac_key FROM task_criteria tc JOIN criteria c ON c.id=tc.criterion_id WHERE task_id='TASK-007' ORDER BY ac_key"
        ),
        ["AC-017", "AC-018"]
    );
    assert_eq!(
        scalar_text(
            &db,
            "SELECT void_reason FROM attestations WHERE voided_at IS NOT NULL"
        ),
        "REPIN_SPEC"
    );
    assert_eq!(reasons(), expected);
    // The comment limit counts characters, and a refused comment changes nothing.
    let cancel = |comment: &str| {
        store.resolve_drift(a, "one", "ATN-001", Cancel, true, None, None, Some(comment))
    };
    let events = scalar_int(&db, "SELECT count(*) FROM events");
    assert!(matches!(
        cancel(&"é".repeat(2001)),
        Err(StoreError::Validation)
    ));
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM events"), events);
    assert_eq!(
        scalar_text(
            &db,
            "SELECT status FROM attention_items WHERE atn_key='ATN-001'"
        ),
        "OPEN"
    );
    assert_eq!(
        cancel(&"é".repeat(2000)).unwrap().body["data"]["task_state"],
        "CANCELED"
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='spec.approved' AND entity_key='SPEC-001'"
        ),
        5
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='spec.drift_detected' AND entity_key=json_extract(payload,'$.task_key')"
        ),
        19
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='attention.opened'"
        ),
        6
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='attention.updated'"
        ),
        13
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='attention.resolved' AND entity_key='ATN-100' AND json_extract(payload,'$.override')=0 AND json_extract(payload,'$.decision')='REPIN_SPEC' AND json_type(payload,'$.comment') IS NULL"
        ),
        1
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM webhook_outbox o JOIN events e ON e.id=o.event_id WHERE e.type LIKE 'attention.%'"
        ),
        21
    );
}

fn proof_fixture() -> (tempfile::TempDir, Store, Connection) {
    fixture(false)
}
fn fixture(legacy: bool) -> (tempfile::TempDir, Store, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("proof.db");
    let store = Store::open(&path)
        .unwrap()
        .with_clock(|| time::OffsetDateTime::UNIX_EPOCH);
    let a = REF_AUDIT;
    store.create_project(a, "one", "One", None).unwrap();
    store.create_spec(a, "one", "Proof", "Intent").unwrap();
    store
        .upsert_requirement(a, "one", "SPEC-001", 1, None, "R", "B")
        .unwrap();
    store
        .set_criteria(
            a,
            "one",
            "REQ-001",
            "append",
            &[
                json!({"kind":"PROOF","description":"quality"}),
                json!({"kind":"PROOF","description":"spec"}),
                json!({"kind":"PROOF","description":"test"}),
                json!({"kind":"HUMAN","description":"inspect"}),
                json!({"kind":"PROOF","description":"other"}),
            ],
        )
        .unwrap();
    if legacy {
        let db = Connection::open(&path).unwrap();
        db.execute_batch(r#"UPDATE criteria SET kind='SPEC',rule_json='{"test":true}' WHERE ac_key='AC-002';
        UPDATE criteria SET kind='EVAL',threshold=0.8,borderline_min=0.6 WHERE ac_key='AC-001';
        INSERT INTO refs SELECT 'ref',id,'REF-001','Legacy guide','1',NULL,printf('%064d',0),NULL,'alice',created_at FROM projects;
        INSERT INTO requirement_refs SELECT id,'ref' FROM requirements;"#).unwrap();
        store
            .upsert_requirement(a, "one", "SPEC-001", 1, Some("REQ-001"), "R", "B")
            .unwrap();
    }
    store
        .approve_spec(a, "one", "SPEC-001", 1, true, None)
        .unwrap();
    store
        .add_webhook(
            a,
            "one",
            "https://example.invalid/events",
            &["grant.issued", "task.delivered"],
            "env:HOOK",
        )
        .unwrap();
    let db = Connection::open(path).unwrap();
    (dir, store, db)
}

fn plan(s: &Store, acs: &[&str]) -> String {
    let a = REF_AUDIT;
    let r = s
        .plan_tasks(
            a,
            "one",
            "SPEC-001",
            1,
            &[json!({"title":"Proof","ac_keys":acs})],
        )
        .unwrap();
    let k = r.body["data"]["task_keys"][0].as_str().unwrap();
    k.to_owned()
}

fn bind(s: &Store, k: &str, h: &str) -> Value {
    let result = s.submit_artifact(
        REF_AUDIT,
        "one",
        k,
        &json!({"artifact_uri":"urn:build:one","artifact_hash":h}),
    );
    assert!(result.is_ok(), "binding {k}: {result:?}");
    result.unwrap().body["data"].clone()
}

fn receipt(
    s: &Store,
    k: &str,
    ac: &str,
    h: &str,
    status: &str,
    score: Option<f64>,
) -> Result<Value, StoreError> {
    let mut body =
        json!({"ac_key":ac,"artifact_hash":h,"status":status,"light":{"text":"3 tests ran"}});
    if let Some(score) = score {
        body["score"] = json!(score);
    }
    s.attest(REF_AUDIT, "one", k, &body)
        .map(|r| r.body["data"].clone())
}

#[test]
fn grant_counter_and_proof_binding() {
    let (_dir, s, c) = proof_fixture();
    for _ in 0..3 {
        let t = plan(&s, &["AC-002"]);
        bind(&s, &t, H1);
        receipt(&s, &t, "AC-002", H1, "PASS", None).unwrap();
    }
    assert_eq!(s.verify_grants("one", None).unwrap(), Ok(3));
    assert_eq!(s.verify_grants("one", Some("GRT-002")).unwrap(), Ok(2));
    exec_ok(
        &c,
        "UPDATE project_counters SET next_val=3 WHERE prefix='GRT'",
    );
    assert_eq!(s.verify_grants("one", None).unwrap(), Err("GRT-003".into()));
    exec_ok(
        &c,
        "UPDATE project_counters SET next_val=4 WHERE prefix='GRT';
 UPDATE attestations SET voided_at='now',void_reason='SUPERSEDED' WHERE att_key='ATT-002'",
    );
    assert_eq!(s.verify_grants("one", None).unwrap(), Err("GRT-002".into()));
    assert_eq!(s.verify_grants("one", Some("GRT-001")).unwrap(), Ok(1));
}

#[test]
fn grant_pin_and_canonical_proof_set() {
    let (dir, store, c) = proof_fixture();
    let key = plan(&store, &["AC-002", "AC-003"]);
    bind(&store, &key, H1);
    for ac in ["AC-002", "AC-003"] {
        receipt(&store, &key, ac, H1, "PASS", None).unwrap();
    }
    drop(c);
    drop(store);
    let verify_copy = |name: &str, sql: &str| {
        let path = dir.path().join(name);
        std::fs::copy(dir.path().join("proof.db"), &path).unwrap();
        let db = Store::open(&path).unwrap();
        exec_ok(&Connection::open(path).unwrap(), sql);
        db.verify_grants("one", None).unwrap()
    };
    let draft = verify_copy("draft.db", "UPDATE spec_revisions SET status='DRAFT'");
    let superseded = verify_copy("old.db", "UPDATE spec_revisions SET status='SUPERSEDED'");
    let reordered = verify_copy(
        "reverse.db",
        "DROP TRIGGER delivery_grants_no_UPDATE;
        UPDATE delivery_grants SET attestation_ids=json_array(attestation_ids->>1,
        attestation_ids->>0,attestation_ids->>1)",
    );
    assert_eq!(
        (draft, superseded, reordered),
        (Err("GRT-001".into()), Ok(1), Ok(1))
    );
}

#[test]
fn a3_first_starts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("first.db");
    let blocker = Connection::open(&path).unwrap();
    exec_ok(&blocker, "PRAGMA journal_mode=WAL; BEGIN IMMEDIATE;");
    let barrier = std::sync::Barrier::new(3);
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(|| {
                barrier.wait();
                Store::open(&path).unwrap();
            });
        }
        barrier.wait();
        std::thread::sleep(std::time::Duration::from_millis(100));
        exec_ok(&blocker, "COMMIT");
    });
    assert_eq!(
        scalar_int(
            &blocker,
            "SELECT count(*) FROM schema_migrations WHERE version=2"
        ),
        1
    );
}

#[test]
fn a3_beta_upgrade() {
    for version in 1..=4 {
        upgrade(version);
    }
}
fn upgrade(version: usize) {
    let (dir, s, source) = fixture(true);
    let k = plan(&s, &["AC-002"]);
    bind(&s, &k, H1);
    receipt(&s, &k, "AC-002", H1, "PASS", None).unwrap();
    for state in [
        "DRAFT",
        "READY",
        "DISPATCHED",
        "IN_PROGRESS",
        "SUBMITTED",
        "EVALUATING",
        "NEEDS_ATTENTION",
        "REJECTED",
        "CANCELED",
    ] {
        let key = plan(&s, &["AC-002", "AC-004"]);
        source
            .execute("UPDATE tasks SET state=? WHERE task_key=?", [state, &key])
            .unwrap();
    }
    source.execute_batch(r#"INSERT INTO task_dependencies SELECT a.id,b.id FROM tasks a,tasks b WHERE a.task_key='TASK-002' AND b.task_key='TASK-001';
 INSERT INTO attention_items(id,project_id,atn_key,task_id,reasons_json,status,created_at)
 SELECT '01JTEST0000000000000000000',project_id,'ATN-001',id,'[{"code":"AMBIGUITY_FLAGGED","detail":"Old question"}]','OPEN',created_at FROM tasks WHERE task_key='TASK-008';
 INSERT INTO project_counters VALUES((SELECT id FROM projects),'ATN',2) ON CONFLICT DO UPDATE SET next_val=2;"#).unwrap();
    let scored = plan(&s, &["AC-001", "AC-002"]);
    bind(&s, &scored, H1);
    source.execute_batch("INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,score,attestor,source,created_at)
 SELECT '01JTEST0000000000000000000',t.project_id,'ATT-002',t.id,c.id,t.artifact_hash,'BORDERLINE',0.7,'old','cli',t.created_at FROM tasks t,criteria c WHERE t.task_key='TASK-011' AND c.ac_key='AC-001';
 UPDATE project_counters SET next_val=3 WHERE prefix='ATT';").unwrap();
    let passed = plan(&s, &["AC-003"]);
    bind(&s, &passed, H1);
    source.execute_batch("INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,status,attestor,source,created_at)
 SELECT '01JTEST0000000000000000001',t.project_id,'ATT-003',t.id,c.id,t.artifact_hash,'PASS','old','cli',t.created_at FROM tasks t,criteria c WHERE t.task_key='TASK-012' AND c.ac_key='AC-003';
 UPDATE project_counters SET next_val=4 WHERE prefix='ATT';").unwrap();
    if version >= 3 {
        source.execute_batch(r#"INSERT INTO flows SELECT 'flow',id,1,'{"steps":{}}','hash','alice',created_at FROM projects;
 UPDATE tasks SET flow_id='flow',step='work',flags_json='["urgent"]' WHERE task_key='TASK-002';"#).unwrap();
    }
    let before = s.verify_grants("one", None).unwrap();
    let path = dir.path().join("beta.db");
    let mut c = Connection::open(&path).unwrap();
    for m in &migrate::MIGRATIONS[..version] {
        migrate::apply_migration(&mut c, m.version, m.sql).unwrap();
    }
    c.execute("ATTACH ? AS fixture", [s.path().unwrap().to_str().unwrap()])
        .unwrap();
    let tables = names(
        &c,
        "SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'refs_fts%' AND name NOT IN ('schema_migrations','sqlite_sequence') ORDER BY rowid",
    );
    let mut tables = tables;
    if version >= 3 {
        let i = tables.iter().position(|t| t == "flows").unwrap();
        let flows = tables.remove(i);
        let j = tables.iter().position(|t| t == "tasks").unwrap();
        tables.insert(j, flows);
    }
    for table in &tables {
        // The fixture is newer and has more columns.
        let columns = names(
            &c,
            &format!("SELECT name FROM pragma_table_info('{table}','main')"),
        )
        .join(",");
        if table == "attestations" {
            exec_ok(
                &c,
                "UPDATE tasks SET state='SUBMITTED' WHERE task_key='TASK-001'",
            );
        }
        exec_ok(
            &c,
            &format!("INSERT INTO main.{table} SELECT {columns} FROM fixture.{table}"),
        );
    }
    exec_ok(
        &c,
        "UPDATE tasks SET state='DELIVERED' WHERE task_key='TASK-001'",
    );
    if version == 1 {
        exec_ok(&c, "CREATE INDEX events_submissions ON events(id)");
        assert!(migrate::apply_migrations(&mut c).is_err());
        assert_eq!(
            scalar_int(&c, "SELECT max(version) FROM schema_migrations"),
            1
        );
        assert_eq!(
            scalar_int(
                &c,
                "SELECT count(*) FROM main.sqlite_master WHERE name='artifact_copies'"
            ),
            0
        );
        exec_ok(&c, "DROP INDEX events_submissions");
    }
    let latest = migrate::MIGRATIONS.last().unwrap().version;
    let backup = dir.path().join(format!("beta.db.before-schema-{latest}"));
    std::fs::write(&backup, "reserved").unwrap();
    for _ in 0..2 {
        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.verify_grants("one", None).unwrap(), before);
        assert_eq!(before, Ok(1));
        assert_eq!(
            scalar_int(&c, "SELECT max(version) FROM schema_migrations"),
            latest
        );
        assert_eq!(scalar_text(&c, "PRAGMA quick_check"), "ok");
        for t in &tables {
            for (a, b) in [("main", "fixture"), ("fixture", "main")] {
                assert_eq!(
                    scalar_int(
                        &c,
                        &format!(
                            "SELECT count(*) FROM (SELECT * FROM {a}.{t} EXCEPT SELECT * FROM {b}.{t})"
                        )
                    ),
                    0,
                    "{t}"
                );
            }
        }
    }

    let backup_file = dir.path().join(format!("beta.db.before-schema-{latest}.1"));
    assert_eq!(std::fs::read_to_string(backup).unwrap(), "reserved");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            backup_file.metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let copy = Connection::open(&backup_file).unwrap();
    assert_eq!(
        scalar_int(&copy, "SELECT max(version) FROM schema_migrations"),
        version as i64
    );
    assert_eq!(scalar_int(&copy, "SELECT count(*) FROM tasks"), 12);
    assert!(
        !dir.path()
            .join(format!("beta.db.before-schema-{latest}.2"))
            .exists()
    );
    let db = Store::open(&path).unwrap();
    for n in 2..=7 {
        assert_eq!(
            db.show_task("one", &format!("TASK-{n:03}")).unwrap()["state"],
            "OPEN"
        );
    }
    let old = db.show_spec("one", "SPEC-001", None).unwrap();
    assert_eq!(old["reqs"][0]["proof"], "FAILED");
    assert_eq!(old["reqs"][0]["criteria"][0]["proof"], "FAILED");
    let task = db.show_task("one", &scored).unwrap();
    assert_eq!(task["checks"][0]["status"], "FAILED");
    assert_eq!(task["attestations"][0]["score"], 0.7);
    let export = db.export_markdown("one", None).unwrap();
    assert!(export.contains("Legacy guide") && export.contains("score 0.7"));
    let a = REF_AUDIT;
    db.resolve_attention(
        a,
        "one",
        "ATN-001",
        ResolveRequest {
            decision: AttentionDecision::RequestRevision,
            confirm: true,
            comment: Some("redo"),
            to_rev: None,
            ac_keys: None,
        },
    )
    .unwrap();
    assert_eq!(
        db.show_task("one", "TASK-008").unwrap()["needs_new_work"],
        true
    );
    bind(&db, "TASK-008", H1);
    assert_eq!(
        receipt(&db, "TASK-008", "AC-002", H1, "PASS", None).unwrap()["task_state"],
        "NEEDS_ATTENTION"
    );
    assert_eq!(
        receipt(&db, &passed, "AC-003", H1, "PASS", None).unwrap()["task_state"],
        "DELIVERED"
    );
    assert_eq!(db.verify_grants("one", None).unwrap(), Ok(2));
    db.draft_spec(a, "one", "SPEC-001", "Intent").unwrap();
    assert_eq!(
        scalar_int(
            &c,
            "SELECT count(DISTINCT content_hash) FROM main.requirements"
        ),
        1
    );
    assert_eq!(
        scalar_int(&c, "SELECT count(*) FROM main.requirement_refs"),
        2
    );
    assert_eq!(
        db.spec_impact("one", "SPEC-001", 2).unwrap()["affected_tasks"],
        json!([])
    );
}
#[test]
fn a3_copy_constraints() {
    let (_dir, s, c) = proof_fixture();
    let key = plan(&s, &["AC-002"]);
    bind(&s, &key, H1);
    let insert =
        "INSERT INTO artifact_copies SELECT id,project_id,artifact_hash,?,'now' FROM tasks";
    for bad in ["a\0".to_owned(), "é".repeat(131073)] {
        assert!(c.execute(insert, [bad]).is_err());
    }
    assert!(c.execute(insert, [b"x"]).is_err());
    exec_err_contains(
        &c,
        &format!("INSERT INTO artifact_copies SELECT id,project_id,'{H2}','x','now' FROM tasks"),
        "binding",
    );
    for hash in ["a", "A".repeat(64).as_str()] {
        c.execute("UPDATE tasks SET artifact_hash=?", [hash])
            .unwrap();
        assert!(c.execute(insert, ["x"]).is_err());
    }
    c.execute("UPDATE tasks SET artifact_hash=?", [H1]).unwrap();
    c.execute(insert, ["é".repeat(131072)]).unwrap();
    exec_err_contains(&c, "UPDATE artifact_copies SET content='x'", "immutable");
    exec_err_contains(&c, "DELETE FROM artifact_copies", "immutable");
    for state in ["DELIVERED", "CANCELED", "REJECTED"] {
        c.execute("UPDATE tasks SET state=?", [state]).unwrap();
        exec_err_contains(&c, "UPDATE tasks SET artifact_hash=NULL", "immutable");
        exec_err_contains(
            &c,
            &format!("UPDATE tasks SET artifact_hash='{H2}'"),
            "immutable",
        );
        exec_ok(&c, "UPDATE tasks SET title='other'");
        assert_eq!(
            scalar_int(&c, "SELECT length(content) FROM artifact_copies"),
            131072
        );
    }
    exec_ok(
        &c,
        "UPDATE tasks SET state='SUBMITTED'; UPDATE tasks SET artifact_hash=NULL",
    );
    assert_eq!(scalar_int(&c, "SELECT count(*) FROM artifact_copies"), 0);
    for state in ["DELIVERED", "CANCELED", "REJECTED"] {
        c.execute("UPDATE tasks SET state=?", [state]).unwrap();
        exec_err_contains(
            &c,
            &format!("UPDATE tasks SET artifact_hash='{H2}'"),
            "immutable",
        );
    }
}

fn snapshot(c: &Connection) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    names(
        c,
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    )
    .iter()
    .map(|t| {
        let mut st = c.prepare(&format!("SELECT * FROM {t} ORDER BY 1")).unwrap();
        let n = st.column_count();
        st.query_map([], |r| (0..n).map(|i| r.get(i)).collect())
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    })
    .collect()
}
#[test]
fn a3_submit_and_guard() {
    let (_dir, s, c) = proof_fixture();
    let h = &novalit_core::canonical::sha256_hex("é\n".as_bytes()).to_string();
    let submit = |k: &str, hash: &str, text: &str| {
        s.submit_artifact(REF_AUDIT,"one",k,&json!({"artifact_uri":"out/a.md","artifact_hash":hash,"artifact_text":text,"summary":"new"}))
    };
    let k = plan(&s, &["AC-002", "AC-003"]);
    let before = snapshot(&c);
    for (text, code) in [
        ("x".to_owned(), "ARTIFACT_HASH_MISMATCH"),
        ("a\0".to_owned(), "VALIDATION_ERROR"),
        ("é".repeat(131073), "VALIDATION_ERROR"),
    ] {
        assert_eq!(submit(&k, h, &text).unwrap_err().to_string(), code);
        assert_eq!(snapshot(&c), before);
    }
    bind(&s, &k, h);
    submit(&k, h, "é\n").unwrap();
    receipt(&s, &k, "AC-002", h, "PASS", None).unwrap();
    assert_eq!(
        submit(&k, h, "é\n").unwrap().body["data"]["voided_attestations"],
        1
    );
    exec_ok(
        &c,
        "DROP TRIGGER artifact_copies_no_UPDATE; UPDATE artifact_copies SET content='tampered'",
    );
    bind(&s, &k, h);
    receipt(&s, &k, "AC-002", h, "PASS", None).unwrap();
    let before = snapshot(&c);
    assert_eq!(
        receipt(&s, &k, "AC-003", h, "PASS", None)
            .unwrap_err()
            .to_string(),
        "ARTIFACT_HASH_MISMATCH"
    );
    assert_eq!(snapshot(&c), before);
    assert_eq!(
        submit(&k, h, "é\n").unwrap().body["data"]["voided_attestations"],
        1
    );
    assert_eq!(
        scalar_text(&c, "SELECT content FROM artifact_copies"),
        "é\n"
    );
    assert_eq!(
        scalar_int(
            &c,
            "SELECT count(*) FROM events WHERE type='task.artifact_changed'"
        ),
        0
    );
    bind(&s, &k, H1);
    assert_eq!(scalar_int(&c, "SELECT count(*) FROM artifact_copies"), 0);
    submit(&k, h, "é\n").unwrap();
    receipt(&s, &k, "AC-002", h, "PASS", None).unwrap();
    receipt(&s, &k, "AC-003", h, "PASS", None).unwrap();
    assert_eq!(s.verify_grants("one", None).unwrap(), Ok(1));
    let k = plan(&s, &["AC-002", "AC-004"]);
    submit(&k, h, "é\n").unwrap();
    receipt(&s, &k, "AC-002", h, "PASS", None).unwrap();
    exec_ok(&c, "UPDATE artifact_copies SET content='changed'");
    let before = snapshot(&c);
    {
        let err = s
            .resolve_attention(
                REF_AUDIT,
                "one",
                "ATN-001",
                novalit_store::ResolveRequest {
                    decision: novalit_core::types::AttentionDecision::Approve,
                    confirm: true,
                    comment: Some("checked"),
                    to_rev: None,
                    ac_keys: None,
                },
            )
            .unwrap_err();
        assert_eq!(err.to_string(), "ARTIFACT_HASH_MISMATCH");
        assert_eq!(snapshot(&c), before);
    }
    assert_eq!(s.verify_grants("one", None).unwrap(), Ok(1));
}

#[test]
fn a3_simultaneous_open_new_file() {
    for _ in 0..8 {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.db");
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            for _ in 0..2 {
                scope.spawn(|| {
                    barrier.wait();
                    let store = Store::open(&path).unwrap();
                    assert_eq!(
                        store.doctor().unwrap()["schema_version"],
                        novalit_store::migrate::MIGRATIONS.last().unwrap().version
                    );
                });
            }
        });
    }
}

#[test]
fn missing_and_failed_proof_are_sealed_together() {
    let (_dir, s, db) = proof_fixture();
    let key = plan(&s, &["AC-001", "AC-002", "AC-004"]);
    let accept = |why: &str, confirm| {
        s.accept_task(
            Audit {
                key: Some("accept"),
                ..REF_AUDIT
            },
            "one",
            &key,
            why,
            confirm,
        )
    };
    assert!(matches!(
        accept("why", true),
        Err(StoreError::InvalidTransition)
    ));
    bind(&s, &key, H1);
    assert!(matches!(
        accept("why", false),
        Err(StoreError::ConfirmRequired)
    ));
    assert!(matches!(accept("  ", true), Err(StoreError::Validation)));
    assert!(receipt(&s, &key, "AC-001", H1, "BORDERLINE", None).is_err());
    assert!(receipt(&s, &key, "AC-001", H1, "PASS", Some(1.0)).is_err());
    assert!(receipt(&s, &key, "AC-004", H1, "PASS", None).is_err());
    assert_eq!(
        receipt(&s, &key, "AC-001", H1, "FAIL", None).unwrap()["task_state"],
        "OPEN"
    );
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM attention_items"), 0);
    let task = s.show_task("one", &key).unwrap();
    assert_eq!(task["submitted_by"], "alice");
    assert_eq!(task["checks"][0]["result"]["by_worker"], true);
    assert_eq!(
        task["checks"],
        s.list_tasks("one", Some("OPEN"), None, None, None).unwrap()["data"]["tasks"][0]["checks"]
    );
    exec_ok(
        &db,
        "CREATE TRIGGER refuse BEFORE INSERT ON delivery_grants BEGIN SELECT RAISE(ABORT,'no grant'); END",
    );
    let before = snapshot(&db);
    assert!(accept("why", true).is_err());
    assert_eq!(snapshot(&db), before);
    exec_ok(&db, "DROP TRIGGER refuse");
    let first = accept("why", true).unwrap();
    assert_eq!(first.body["data"]["grant_mode"], "HUMAN_OVERRIDE");
    assert!(accept("why", true).unwrap().replayed);
    let grant = s.show_grant("one", "GRT-001").unwrap();
    let reasons = &grant["override_reasons_json"];
    assert_eq!(reasons[0]["code"], "GATE_FAILED");
    assert_eq!(reasons[1]["code"], "MISSING_EVIDENCE");
    assert_eq!(reasons[2]["code"], "HUMAN_CRITERION");
    assert_eq!(
        s.show_task("one", &key).unwrap()["checks"][2]["status"],
        "MISSING"
    );
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM attention_items WHERE status='RESOLVED' AND comment='why'"
        ),
        1
    );
    assert_eq!(s.verify_grants("one", None).unwrap(), Ok(1));
}

#[test]
fn revision_requires_fresh_work_even_with_the_same_hash() {
    let (_dir, s, _db) = proof_fixture();
    let key = plan(&s, &["AC-002", "AC-004"]);
    let show = || s.show_task("one", &key).unwrap();
    assert!(show()["submitted_by"].is_null());
    bind(&s, &key, H1);
    let pass = || receipt(&s, &key, "AC-002", H1, "PASS", None);
    assert_eq!(pass().unwrap()["task_state"], "NEEDS_ATTENTION");
    assert!(matches!(
        s.accept_task(REF_AUDIT, "one", &key, "yes", true),
        Err(StoreError::ApproveInstead)
    ));
    let decide = |item: &str, decision, comment| {
        s.resolve_attention(
            REF_AUDIT,
            "one",
            item,
            ResolveRequest {
                decision,
                comment,
                confirm: true,
                to_rev: None,
                ac_keys: None,
            },
        )
    };
    for why in [None, Some(" ")] {
        assert!(matches!(
            decide("ATN-001", AttentionDecision::RequestRevision, why),
            Err(StoreError::Validation)
        ));
    }
    decide("ATN-001", AttentionDecision::RequestRevision, Some("redo")).unwrap();
    assert_eq!(show()["needs_new_work"], true);
    assert!(pass().is_err());
    assert!(s.accept_task(REF_AUDIT, "one", &key, "yes", true).is_err());
    s.submit_artifact(
        Audit {
            actor: "bob",
            ..REF_AUDIT
        },
        "one",
        &key,
        &json!({"artifact_uri":"urn:replacement","artifact_hash":H1}),
    )
    .unwrap();
    let task = show();
    assert_eq!(task["state"], "OPEN");
    assert_eq!(task["needs_new_work"], false);
    assert_eq!(task["submitted_by"], "bob");
    assert_eq!(task["checks"][0]["status"], "MISSING");
    assert!(task["checks"][0]["result"].is_null());
    pass().unwrap();
    assert_eq!(show()["checks"][0]["result"]["by_worker"], false);
    decide("ATN-002", AttentionDecision::Approve, None).unwrap();
    assert_eq!(show()["checks"][1]["status"], "PASSED");
    assert_eq!(s.verify_grants("one", None).unwrap(), Ok(1));
}

#[test]
fn backup_failure_leaves_the_old_database_untouched() {
    let dir = tempfile::tempdir().unwrap();
    // The original fits in one filename component. The backup suffix cannot.
    let path = dir.path().join("a".repeat(246));
    let mut c = Connection::open(&path).unwrap();
    migrate::apply_migration(&mut c, 1, migrate::MIGRATION_0001_SQL).unwrap();
    drop(c);
    let before = std::fs::read(&path).unwrap();
    assert!(Store::open(&path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn last_result_replaces_failure_and_grants_atomically() {
    let (_dir, s, db) = proof_fixture();
    let key = plan(&s, &["AC-002", "AC-001"]);
    assert_eq!(bind(&s, &key, H1)["state"], "OPEN");
    let result = |ac, status| receipt(&s, &key, ac, H1, status, None);
    assert_eq!(result("AC-002", "PASS").unwrap()["task_state"], "OPEN");
    assert_eq!(result("AC-001", "FAIL").unwrap()["task_state"], "OPEN");
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM attention_items"), 0);
    exec_ok(
        &db,
        "CREATE TRIGGER refuse BEFORE INSERT ON delivery_grants BEGIN SELECT RAISE(ABORT,'no grant'); END",
    );
    let before = snapshot(&db);
    assert!(result("AC-001", "PASS").is_err());
    assert_eq!(snapshot(&db), before);
    exec_ok(&db, "DROP TRIGGER refuse");
    assert_eq!(result("AC-001", "PASS").unwrap()["task_state"], "DELIVERED");
    let task = s.show_task("one", &key).unwrap();
    assert_eq!(task["grant"]["mode"], "AUTO");
    assert_eq!(task["checks"][0]["result"]["att_key"], "ATT-003");
    assert_eq!(task["checks"][1]["result"]["att_key"], "ATT-001");
    assert!(task["attestations"][0].get("score").is_none());
}

#[test]
fn drift_blocks_acceptance_and_repin_clears_work() {
    let (_dir, s, _db) = proof_fixture();
    let key = plan(&s, &["AC-004"]);
    let submitted = bind(&s, &key, H1);
    assert_eq!(submitted["state"], "NEEDS_ATTENTION");
    assert_eq!(submitted["reasons"].as_array().unwrap().len(), 1);
    assert_eq!(submitted["reasons"][0]["code"], "HUMAN_CRITERION");
    let a = REF_AUDIT;
    s.draft_spec(a, "one", "SPEC-001", "Changed").unwrap();
    s.approve_spec(a, "one", "SPEC-001", 2, true, None).unwrap();
    let task = s.show_task("one", &key).unwrap();
    let reasons = task["attention"]["reasons"].as_array().unwrap();
    assert_eq!(reasons[0]["code"], "SPEC_DRIFT");
    assert_eq!(reasons.len(), 1);
    assert!(matches!(
        s.accept_task(a, "one", &key, "why", true),
        Err(StoreError::InvalidTransition)
    ));
    s.resolve_attention(
        a,
        "one",
        "ATN-001",
        ResolveRequest {
            decision: AttentionDecision::RepinSpec,
            confirm: true,
            comment: None,
            to_rev: Some(2),
            ac_keys: Some(&["AC-009"]),
        },
    )
    .unwrap();
    let task = s.show_task("one", &key).unwrap();
    assert_eq!(task["state"], "OPEN");
    assert!(task["artifact_hash"].is_null() && task["submitted_by"].is_null());
    assert_eq!(
        s.show_spec("one", "SPEC-001", None).unwrap()["reqs"][0]["criteria"][3]["proof"],
        "NO_PROOF"
    );
    assert_eq!(bind(&s, &key, H1)["state"], "NEEDS_ATTENTION");
    s.resolve_attention(
        a,
        "one",
        "ATN-002",
        ResolveRequest {
            decision: AttentionDecision::Approve,
            confirm: true,
            comment: None,
            to_rev: None,
            ac_keys: None,
        },
    )
    .unwrap();
    assert_eq!(
        s.show_spec("one", "SPEC-001", None).unwrap()["reqs"][0]["criteria"][3]["proof"],
        "PROVEN"
    );
    assert_eq!(
        s.show_spec("one", "SPEC-001", Some(1)).unwrap()["reqs"][0]["criteria"][3]["proof"],
        "NO_PROOF"
    );
}

#[test]
fn ac_dlv_009_reject_late_h1() {
    let (dir, s, c) = proof_fixture();
    let k = &plan(&s, &["AC-001", "AC-002", "AC-003", "AC-004"]);
    assert_eq!(bind(&s, k, H1)["state"], "OPEN");
    let submit = |ac, h, status, score| receipt(&s, k, ac, h, status, score);
    assert_eq!(
        submit("AC-002", H1, "PASS", None).unwrap()["att_key"],
        "ATT-001"
    );
    assert_eq!(
        submit("AC-003", H1, "PASS", None).unwrap()["task_state"],
        "OPEN"
    );
    assert_eq!(
        scalar_int(
            &c,
            "SELECT count(*) FROM attestations WHERE voided_at IS NULL"
        ),
        2
    );
    let changed = || {
        scalar_int(
            &c,
            "SELECT count(*) FROM events WHERE type='task.artifact_changed'",
        )
    };
    assert_eq!(changed(), 0);
    assert_eq!(bind(&s, k, H2)["voided_attestations"], 2);
    assert_eq!(changed(), 1);
    assert_eq!(
        scalar_int(
            &c,
            "SELECT count(*) FROM attestations WHERE voided_at IS NOT NULL AND void_reason='ARTIFACT_HASH_CHANGED'"
        ),
        2
    );
    assert_eq!(
        scalar_int(
            &c,
            "SELECT count(*) FROM events WHERE type='attestation.voided'"
        ),
        2
    );
    let events = || scalar_int(&c, "SELECT count(*) FROM events");
    let before = events();
    assert_eq!(
        submit("AC-002", H1, "PASS", None).unwrap_err().to_string(),
        "ARTIFACT_HASH_MISMATCH"
    );
    for (ac, status, score) in [
        ("AC-005", "PASS", None),
        ("AC-004", "PASS", None),
        ("AC-002", "PASS", Some(1.0)),
        ("AC-003", "BORDERLINE", None),
        ("AC-001", "PASS", Some(1.1)),
        ("AC-001", "PASS", Some(0.9)),
        ("AC-001", "FAIL", Some(0.8)),
        ("AC-001", "BORDERLINE", Some(0.91)),
    ] {
        assert!(matches!(
            submit(ac, H2, status, score),
            Err(StoreError::Validation)
        ));
    }
    assert_eq!(events(), before);
    assert_eq!(scalar_int(&c, "SELECT count(*) FROM attestations"), 2);
    assert_eq!(
        submit("AC-002", H2, "PASS", None).unwrap()["att_key"],
        "ATT-003"
    );
    let partial = submit("AC-002", H2, "PASS", None).unwrap();
    assert_eq!(partial["task_state"], "OPEN");
    let task = s.show_task("one", k).unwrap();
    assert_eq!(task["checks"][0]["status"], "MISSING");
    assert_eq!(task["checks"][2]["status"], "MISSING");
    assert_eq!(
        scalar_text(
            &c,
            "SELECT void_reason FROM attestations WHERE att_key='ATT-003' AND voided_at IS NOT NULL"
        ),
        "SUPERSEDED"
    );
    assert_eq!(
        names(
            &c,
            "SELECT att_key FROM attestations WHERE voided_at IS NULL"
        ),
        ["ATT-004"]
    );
    assert_eq!(scalar_int(&c, "SELECT count(*) FROM attention_items"), 0);
    let t = plan(&s, &["AC-001", "AC-002", "AC-003"]);
    bind(&s, &t, H2);
    for ac in ["AC-003", "AC-002"] {
        receipt(&s, &t, ac, H2, "PASS", None).unwrap();
    }
    let delivered = receipt(&s, &t, "AC-001", H2, "PASS", None).unwrap();
    assert_eq!(delivered["grant_key"], "GRT-001");
    assert_eq!(delivered["task_state"], "DELIVERED");
    assert_eq!(scalar_int(&c, "SELECT count(*) FROM delivery_grants"), 1);
    assert_eq!(scalar_int(&c,"SELECT count(*) FROM delivery_grants g JOIN tasks t ON t.id=g.task_id
 WHERE t.state='DELIVERED' AND g.mode='AUTO' AND g.approved_by IS NULL AND g.override_reasons_json IS NULL
 AND g.prev_hash='GENESIS' AND g.artifact_hash=t.artifact_hash AND g.spec_rev_id=t.spec_rev_id AND g.artifact_uri='urn:build:one'
 AND g.issued_at='1970-01-01T00:00:00.000Z' AND length(g.grant_hash)=64
 AND g.attestation_ids=(SELECT json_group_array(id) FROM (SELECT id FROM attestations WHERE task_id=t.id AND voided_at IS NULL ORDER BY id))"),1);
    // Hand-ordered RFC 8785 fields for these ASCII strings. Only random
    // ULIDs come from the fixture; do not call the grant serializer.
    let canonical = scalar_text(&c,"SELECT json_object(
        'approved_by',NULL,'artifact_hash','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        'artifact_uri','urn:build:one','attestation_ids',json(attestation_ids),
        'grant_key','GRT-001','id',id,'issued_at','1970-01-01T00:00:00.000Z',
        'mode','AUTO','override_reasons_json',NULL,'prev_hash','GENESIS',
        'project_id',project_id,'spec_rev_id',spec_rev_id,'task_id',task_id)
        FROM delivery_grants");
    assert_eq!(
        scalar_text(&c, "SELECT grant_hash FROM delivery_grants"),
        novalit_core::canonical::sha256_hex(canonical.as_bytes()).to_string()
    );
    let payload = json!({"task_key":t,"grant_key":"GRT-001","mode":"AUTO","artifact_hash":H2,"override_reasons_json":null});
    let rows = names(
        &c,
        "SELECT payload FROM events WHERE type IN ('grant.issued','task.delivered')",
    );
    assert_eq!(rows.len(), 2);
    for row in rows {
        assert_eq!(serde_json::from_str::<Value>(&row).unwrap(), payload);
    }
    assert_eq!(
        names(
            &c,
            "SELECT type FROM events JOIN webhook_outbox o ON o.event_id=events.id WHERE o.status='PENDING' ORDER BY events.id"
        ),
        ["grant.issued", "task.delivered"]
    );
    assert_eq!(s.verify_grants("one", None).unwrap(), Ok(1));
    drop(c);
    drop(s);
    let copy = dir.path().join("copy.db");
    std::fs::copy(dir.path().join("proof.db"), &copy).unwrap();
    let corrupt = Connection::open(&copy).unwrap();
    exec_ok(
        &corrupt,
        "DROP TRIGGER delivery_grants_no_UPDATE; UPDATE delivery_grants SET artifact_uri='urn:changed'",
    );
    assert_eq!(
        Store::open(copy)
            .unwrap()
            .verify_grants("one", None)
            .unwrap(),
        Err("GRT-001".into())
    );
}

#[test]
fn proof_follows_current_version_then_sealed_passes_only() {
    let (_dir, s, _) = fixture(true);
    let proof = |i: usize| {
        s.show_spec("one", "SPEC-001", None).unwrap()["reqs"][0]["criteria"][i]["proof"].clone()
    };
    let delivered = plan(&s, &["AC-001"]);
    bind(&s, &delivered, H1);
    receipt(&s, &delivered, "AC-001", H1, "PASS", None).unwrap();
    assert_eq!(proof(0), "PROVEN"); // legacy EVAL
    let open = plan(&s, &["AC-001", "AC-002", "AC-003"]);
    assert_eq!(proof(0), "NO_PROOF");
    bind(&s, &open, H1);
    receipt(&s, &open, "AC-001", H1, "FAIL", None).unwrap();
    let other = plan(&s, &["AC-001"]);
    assert_eq!(proof(0), "FAILED");
    bind(&s, &open, H2);
    assert_eq!(proof(0), "NO_PROOF");
    receipt(&s, &open, "AC-002", H2, "PASS", None).unwrap();
    receipt(&s, &open, "AC-003", H2, "FAIL", None).unwrap();
    s.accept_task(REF_AUDIT, "one", &open, "Exception", true)
        .unwrap();
    s.cancel_task(REF_AUDIT, "one", &other, "unused", true)
        .unwrap();
    assert_eq!(proof(0), "NO_PROOF");
    assert_eq!(proof(1), "PROVEN");
    assert_eq!(proof(2), "NO_PROOF");
    let new = plan(&s, &["AC-001"]);
    bind(&s, &new, H1);
    receipt(&s, &new, "AC-001", H1, "PASS", None).unwrap();
    assert_eq!(proof(0), "PROVEN");
}

#[test]
fn proof_requires_matching_lineage_text_kind_and_legacy_thresholds() {
    for (edit, want) in [
        ("SELECT 1", "PROVEN"),
        (
            "UPDATE requirements SET title='Changed' WHERE req_key='REQ-002'",
            "NO_PROOF",
        ),
        (
            "UPDATE requirements SET body='Changed' WHERE req_key='REQ-002'",
            "NO_PROOF",
        ),
        (
            "UPDATE criteria SET description='Changed' WHERE ac_key='AC-006'",
            "NO_PROOF",
        ),
        (
            "UPDATE criteria SET lineage_id=id WHERE ac_key='AC-006'",
            "NO_PROOF",
        ),
        (
            "UPDATE criteria SET threshold=0.9 WHERE ac_key='AC-006'",
            "NO_PROOF",
        ),
        (
            "UPDATE criteria SET borderline_min=0.5 WHERE ac_key='AC-006'",
            "NO_PROOF",
        ),
        (
            "UPDATE criteria SET kind='SPEC',threshold=NULL,borderline_min=NULL WHERE ac_key='AC-006'",
            "NO_PROOF",
        ),
    ] {
        let (_dir, s, c) = fixture(true);
        let t = plan(&s, &["AC-001"]);
        bind(&s, &t, H1);
        receipt(&s, &t, "AC-001", H1, "PASS", None).unwrap();
        s.draft_spec(REF_AUDIT, "one", "SPEC-001", "Next").unwrap();
        c.execute_batch(edit).unwrap();
        s.approve_spec(REF_AUDIT, "one", "SPEC-001", 2, true, None)
            .unwrap();
        let proof = |rev| {
            s.show_spec("one", "SPEC-001", Some(rev)).unwrap()["reqs"][0]["criteria"][0]["proof"]
                .clone()
        };
        assert_eq!(proof(1), "PROVEN");
        assert_eq!(proof(2), want, "{edit}");
    }
}

#[test]
fn human_proof_requires_a_request_for_that_check() {
    let (_dir, s, c) = proof_fixture();
    let t = plan(&s, &["AC-004"]);
    bind(&s, &t, H1);
    s.resolve_attention(
        REF_AUDIT,
        "one",
        "ATN-001",
        ResolveRequest {
            decision: AttentionDecision::Approve,
            confirm: true,
            comment: None,
            to_rev: None,
            ac_keys: None,
        },
    )
    .unwrap();
    let proof =
        || s.show_spec("one", "SPEC-001", None).unwrap()["reqs"][0]["criteria"][3]["proof"].clone();
    assert_eq!(proof(), "PROVEN");
    c.execute_batch(r#"UPDATE attention_items SET reasons_json='[{"code":"HUMAN_CRITERION","ac_key":"AC-005"}]'"#).unwrap();
    assert_eq!(proof(), "NO_PROOF");
    assert_eq!(
        s.show_task("one", &t).unwrap()["checks"][0]["status"],
        "MISSING"
    );
}

#[test]
fn proof_needs_a_sealed_pass_and_never_lights_a_draft() {
    let (_dir, s, c) = proof_fixture();
    let task = plan(&s, &["AC-001"]);
    bind(&s, &task, H1);
    receipt(&s, &task, "AC-001", H1, "PASS", None).unwrap();
    let proof =
        || s.show_spec("one", "SPEC-001", None).unwrap()["reqs"][0]["criteria"][0]["proof"].clone();
    assert_eq!(proof(), "PROVEN");
    exec_ok(&c, "UPDATE spec_revisions SET status='DRAFT'");
    assert_eq!(proof(), "NO_PROOF");
    exec_ok(
        &c,
        "UPDATE spec_revisions SET status='APPROVED';
        DROP TRIGGER delivery_grants_no_UPDATE;
        UPDATE delivery_grants SET attestation_ids='[]'",
    );
    assert_eq!(
        s.show_task("one", &task).unwrap()["checks"][0]["status"],
        "PASSED"
    );
    assert_eq!(proof(), "NO_PROOF");
}

#[test]
fn ac_100_101_106_decision_boundaries_and_immutable_history() {
    let (_dir, s, db) = proof_fixture();
    let a = REF_AUDIT;
    let key = plan(&s, &["AC-001"]);
    let spec = "SPEC-001";
    s.draft_spec(a, "one", spec, "Intent").unwrap();
    let propose = || s.propose_spec(a, "one", spec, 2);
    let revise =
        |comment: &str| s.decide_spec(a, "one", spec, 2, "REQUEST_REVISION", comment, true);
    let ask = |question: &str| s.ask_task(a, "one", &key, question);
    let answer = |answer: &str| s.answer_task(a, "one", &key, answer, true);
    let state = || s.show_spec("one", spec, None).unwrap()["proposal"]["state"].clone();
    assert!(matches!(revise("more"), Err(StoreError::InvalidTransition)));
    assert!(matches!(answer("yes"), Err(StoreError::InvalidTransition)));
    propose().unwrap();
    let long = "é".repeat(2001);
    let limit = "é".repeat(2000);
    for bad in ["", "  \t\n", &long] {
        assert!(matches!(revise(bad), Err(StoreError::Validation)));
        assert!(matches!(ask(bad), Err(StoreError::Validation)));
    }
    ask(&limit).unwrap();
    for bad in ["", "   ", &long] {
        assert!(matches!(answer(bad), Err(StoreError::Validation)));
    }
    answer(&limit).unwrap();
    revise(&limit).unwrap();
    propose().unwrap();
    s.upsert_requirement(a, "one", spec, 2, Some("REQ-002"), "R", "B")
        .unwrap();
    assert_eq!(state(), "PROPOSED");
    s.upsert_requirement(a, "one", spec, 2, Some("REQ-002"), "Changed", "B")
        .unwrap();
    assert_eq!(state(), "WRITING");
    propose().unwrap();
    s.set_criteria(
        a,
        "one",
        "REQ-002",
        "replace",
        &[json!({"ac_key":"AC-006","kind":"PROOF","description":"new"})],
    )
    .unwrap();
    assert_eq!(state(), "WRITING");
    propose().unwrap();
    s.remove_requirement(a, "one", spec, 2, "REQ-002", true)
        .unwrap();
    assert_eq!(state(), "WRITING");
    assert!(matches!(propose(), Err(StoreError::Validation)));
    for table in ["spec_decisions", "task_questions"] {
        exec_err_contains(&db, &format!("UPDATE {table} SET actor='x'"), "immutable");
        exec_err_contains(&db, &format!("DELETE FROM {table}"), "immutable");
    }
    assert_eq!(
        scalar_int(
            &db,
            "SELECT count(*) FROM events WHERE type='spec.proposed'"
        ),
        4
    );
}

#[test]
fn ac_105_question_does_not_resolve_human_review_or_drift() {
    let (_dir, s, db) = proof_fixture();
    let a = REF_AUDIT;
    let key = plan(&s, &["AC-004"]);
    let ask = || s.ask_task(a, "one", &key, "Ready?").unwrap();
    let answer =
        || s.answer_task(a, "one", &key, "Yes", true).unwrap().body["data"]["task_state"].clone();
    ask();
    assert_eq!(bind(&s, &key, H1)["state"], "OPEN");
    assert_eq!(answer(), "NEEDS_ATTENTION");
    ask();
    let approve = || {
        s.resolve_attention(
            a,
            "one",
            "ATN-001",
            ResolveRequest {
                decision: AttentionDecision::Approve,
                confirm: true,
                comment: Some("Looks good"),
                to_rev: None,
                ac_keys: None,
            },
        )
    };
    assert!(matches!(approve(), Err(StoreError::OpenQuestion)));
    assert_eq!(answer(), "NEEDS_ATTENTION");
    approve().unwrap();
    assert_eq!(
        scalar_text(
            &db,
            "SELECT payload->>'comment' FROM events WHERE type='attention.resolved'"
        ),
        "Looks good"
    );
    let other = plan(&s, &["AC-001"]);
    s.ask_task(a, "one", &other, "Still needed?").unwrap();
    s.draft_spec(a, "one", "SPEC-001", "Changed").unwrap();
    s.approve_spec(a, "one", "SPEC-001", 2, true, None).unwrap();
    let queue = s.list_attention("one", Some("OPEN"), None, None).unwrap();
    assert_eq!(queue["data"]["questions"][0]["task_key"], other);
    assert_eq!(
        queue["data"]["items"][0]["reasons"][0]["code"],
        "SPEC_DRIFT"
    );
    s.answer_task(a, "one", &other, "Yes", true).unwrap();
    let task = s.show_task("one", &other).unwrap();
    assert_eq!(task["state"], "NEEDS_ATTENTION");
    assert_eq!(task["attention"]["reasons"][0]["code"], "SPEC_DRIFT");
    assert_eq!(scalar_int(&db, "SELECT count(*) FROM delivery_grants"), 1);
}

#[test]
fn ac_107_108_override_keeps_words_without_announcing_proof() {
    let (_dir, s, db) = proof_fixture();
    let key = plan(&s, &["AC-001"]);
    bind(&s, &key, H1);
    s.accept_task(REF_AUDIT, "one", &key, "Exception", true)
        .unwrap();
    for kind in ["attention.resolved", "grant.issued", "task.delivered"] {
        assert_eq!(
            scalar_int(
                &db,
                &format!(
                    "SELECT count(*) FROM events WHERE type='{kind}' AND payload->>'comment'='Exception'"
                )
            ),
            1,
            "{kind}"
        );
    }
    assert_eq!(
        scalar_int(&db, "SELECT count(*) FROM events WHERE type='spec.proven'"),
        0
    );
}

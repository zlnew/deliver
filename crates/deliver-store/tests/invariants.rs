//! REQ-DLV-001/009/010/014/020, AC-DLV-009 (TASK-008): SQLite bootstrap schema.
//! Expected values below are hand-written literals from 05-data-schema.md.

use deliver_store::db::{Connection, Store};
use deliver_store::migrate;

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
    let path = dir.path().join("deliver-test.db");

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
    ];
    let expected_indexes = [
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
    ];
    let expected_triggers = [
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
            2,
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
            scalar_int(&w, "SELECT count(*) FROM schema_migrations WHERE version=2"),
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

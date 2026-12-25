//! Versions of the steps, and the upgrade that brings them.
use deliver_core::{flow::Reason, types::ActorSource};
use deliver_store::{
    Audit, Store, StoreError,
    db::Connection,
    migrate::{MIGRATIONS, apply_migration},
};
use serde_json::{Value, json};

const A: Audit<'static> = Audit {
    actor: "planner",
    source: ActorSource::Cli,
    key: None,
};

fn flow(minutes: u32) -> Value {
    json!({"start":"write","steps":{
        "write":{"do":"Write it.","minutes":minutes,"makes":"artifact","next":{"ok":"decide"}}}})
}

fn store() -> (tempfile::TempDir, Store, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("flows.db");
    let store = Store::open(&path).unwrap();
    for slug in ["one", "two"] {
        store.create_project(A, slug, slug, None).unwrap();
    }
    (dir, store, Connection::open(path).unwrap())
}

fn count(c: &Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn versions_never_change() {
    let (_dir, s, c) = store();
    assert!(matches!(
        s.show_flow("one", None),
        Err(StoreError::NotFound)
    ));
    let set = |slug: &str, minutes| s.set_flow(A, slug, &flow(minutes)).unwrap().body;
    let first = set("one", 1);
    assert_eq!(first["data"]["version"], 1);
    assert_eq!(first["data"]["saved"], true);
    // The same steps again are not a new version, also with other spacing.
    let again = set("one", 1);
    assert_eq!(again["data"]["version"], 1);
    assert_eq!(again["data"]["saved"], false);
    assert_eq!(set("one", 2)["data"]["version"], 2);
    // Going back to old steps is a new version too.
    let back = set("one", 1);
    assert_eq!(back["data"]["version"], 3);
    assert_eq!(back["data"]["body_hash"], first["data"]["body_hash"]);
    // Every project counts for itself.
    assert_eq!(set("two", 9)["data"]["version"], 1);

    let newest = s.show_flow("one", None).unwrap();
    assert_eq!(newest["version"], 3);
    assert_eq!(newest["body"], flow(1));
    assert_eq!(newest["created_by"], "planner");
    let all: Vec<_> = newest["versions"].as_array().unwrap().iter().collect();
    assert_eq!(all.len(), 3);
    assert_eq!(s.show_flow("one", Some(2)).unwrap()["body"], flow(2));
    assert!(matches!(
        s.show_flow("one", Some(4)),
        Err(StoreError::NotFound)
    ));
    assert!(matches!(
        s.show_flow("one", Some(0)),
        Err(StoreError::Validation)
    ));
    assert!(matches!(
        s.show_flow("three", None),
        Err(StoreError::NotFound)
    ));

    for sql in ["UPDATE flows SET body_hash='x'", "DELETE FROM flows"] {
        let error = c.execute_batch(sql).unwrap_err().to_string();
        assert!(error.contains("immutable"), "{error}");
    }
    let events = "SELECT count(*) FROM events WHERE type='flow.saved' AND actor='planner'";
    assert_eq!(count(&c, events), 4);
}

#[test]
fn a_refused_flow_leaves_nothing() {
    let (_dir, s, c) = store();
    let before = count(&c, "SELECT count(*) FROM events");
    let mut bad = flow(1);
    bad["steps"]["write"]["run"] = json!("rm -rf");
    bad["steps"]["write"].as_object_mut().unwrap().remove("do");
    let Err(StoreError::InvalidFlow(error)) = s.set_flow(A, "one", &bad) else {
        panic!("a command line was saved")
    };
    assert_eq!(error.reason, Reason::Name);
    assert_eq!(error.at.as_deref(), Some("write"));
    assert_eq!(count(&c, "SELECT count(*) FROM flows"), 0);
    assert_eq!(count(&c, "SELECT count(*) FROM events"), before);
    s.archive_project(A, "two", true).unwrap();
    assert!(matches!(
        s.set_flow(A, "two", &flow(1)),
        Err(StoreError::Archived)
    ));
}

#[test]
fn a_repeated_request_saves_once() {
    let (_dir, s, c) = store();
    let keyed = Audit {
        key: Some("save-1"),
        ..A
    };
    let first = s.set_flow(keyed, "one", &flow(1)).unwrap();
    s.set_flow(A, "one", &flow(2)).unwrap();
    let replay = s.set_flow(keyed, "one", &flow(1)).unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.body, first.body);
    assert_eq!(count(&c, "SELECT count(*) FROM flows"), 2);
}

/// The columns of a table as they are now, to compare after the upgrade.
fn columns(c: &Connection, table: &str) -> String {
    let mut query = c
        .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
        .unwrap();
    let names: Vec<String> = query
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    names.join(",")
}

fn rows(c: &Connection, tables: &[(String, String)]) -> Vec<Vec<Vec<rusqlite::types::Value>>> {
    tables
        .iter()
        .map(|(table, columns)| {
            let mut query = c
                .prepare(&format!("SELECT {columns} FROM {table} ORDER BY rowid"))
                .unwrap();
            let n = query.column_count();
            query
                .query_map([], |r| (0..n).map(|i| r.get(i)).collect())
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        })
        .collect()
}

#[test]
fn the_upgrade_from_schema_2_only_adds() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    let mut c = Connection::open(&path).unwrap();
    for old in &MIGRATIONS[..2] {
        apply_migration(&mut c, old.version, old.sql).unwrap();
    }
    let hash = "a".repeat(64);
    c.execute_batch(&format!(
        "INSERT INTO projects(id,slug,name,created_at) VALUES('p1','one','One','now');
         INSERT INTO specs(id,project_id,spec_key,title,created_at) VALUES('s1','p1','SPEC-001','Spec','now');
         INSERT INTO spec_revisions(id,project_id,spec_id,rev,status,content,content_hash,created_by,created_at)
           VALUES('v1','p1','s1',1,'APPROVED','x','{hash}','a','now');
         INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,artifact_uri,artifact_hash,created_at,updated_at)
           VALUES('t1','p1','TASK-001','s1','v1','Done','low','DELIVERED','file:a','{hash}','now','now'),
                 ('t2','p1','TASK-002','s1','v1','Open','high','SUBMITTED','file:b','{hash}','now','now');
         INSERT INTO artifact_copies VALUES('t2','p1','{hash}','text','now');
         INSERT INTO delivery_grants(id,project_id,grant_key,task_id,spec_rev_id,artifact_uri,artifact_hash,attestation_ids,mode,prev_hash,grant_hash,issued_at)
           VALUES('g1','p1','GRT-001','t1','v1','file:a','{hash}','[]','AUTO','GENESIS','{hash}','now');"
    ))
    .unwrap();
    let schema = "SELECT group_concat(name||coalesce(sql,''),'|') FROM
        (SELECT name,sql FROM sqlite_master WHERE name<>'tasks' AND name NOT IN
         ('flows','task_steps','flows_no_UPDATE','flows_no_DELETE','flags_unbound','one_holder',
          'steps_page','steps_ended','steps_no_DELETE') AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name)";
    let schema = |c: &Connection| c.query_row(schema, [], |r| r.get::<_, String>(0)).unwrap();
    let mut query = c
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'refs_fts%' AND name NOT IN ('schema_migrations','sqlite_sequence')")
        .unwrap();
    let tables: Vec<(String, String)> = query
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .map(|t| t.map(|t| (t.clone(), columns(&c, &t))).unwrap())
        .collect();
    drop(query);
    let (before, objects) = (rows(&c, &tables), schema(&c));

    let upgraded = Store::open(&path).unwrap();
    assert_eq!(upgraded.doctor().unwrap()["schema_version"], 3);
    assert_eq!(rows(&c, &tables), before);
    assert_eq!(schema(&c), objects);
    assert_eq!(
        count(&c, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    // Old tasks have no steps, and nobody looked for flags.
    let untouched = "SELECT count(*) FROM tasks WHERE flow_id IS NULL AND step IS NULL
        AND step_tries_json='{}' AND flags_json IS NULL";
    assert_eq!(count(&c, untouched), 2);
}

#[test]
fn the_database_itself_keeps_the_promises() {
    let (_dir, s, c) = store();
    s.set_flow(A, "one", &flow(1)).unwrap();
    s.create_spec(A, "one", "Spec", "x").unwrap();
    c.execute_batch(
        "INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,artifact_hash,flow_id,step,flags_json,created_at,updated_at)
           SELECT 't1',p.id,'TASK-001',s.id,v.id,'T','low','IN_PROGRESS','a',f.id,'write','[]','now','now'
           FROM projects p JOIN specs s ON s.project_id=p.id JOIN spec_revisions v ON v.spec_id=s.id JOIN flows f ON f.project_id=p.id;",
    )
    .unwrap();
    let take = |id: &str| {
        c.execute(
            "INSERT INTO task_steps(id,project_id,task_id,step,try,taken_by,lease_token,taken_at,until)
             SELECT ?1,project_id,id,step,1,'a',?1,'now','then' FROM tasks",
            [id],
        )
    };
    let refused = |sql: &str, why: &str| {
        let error = c.execute_batch(sql).unwrap_err().to_string();
        assert!(error.contains(why), "{sql}: {error}");
    };
    refused("UPDATE tasks SET step=NULL", "CHECK");
    refused("UPDATE tasks SET flags_json='{}'", "CHECK");
    take("k1").unwrap();
    assert!(take("k2").unwrap_err().to_string().contains("UNIQUE"));
    refused("UPDATE task_steps SET answer='ok'", "CHECK");
    c.execute_batch("UPDATE task_steps SET answer='ok',ended_at='now'")
        .unwrap();
    refused("UPDATE task_steps SET note='other'", "immutable");
    refused("DELETE FROM task_steps", "immutable");
    take("k2").unwrap();
    // New work: nobody looked at it yet.
    c.execute_batch("UPDATE tasks SET title='same work'")
        .unwrap();
    assert_eq!(count(&c, "SELECT flags_json='[]' FROM tasks"), 1);
    c.execute_batch("UPDATE tasks SET artifact_hash='b'")
        .unwrap();
    assert_eq!(count(&c, "SELECT flags_json IS NULL FROM tasks"), 1);
}

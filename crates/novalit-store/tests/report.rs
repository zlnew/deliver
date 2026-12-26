//! REST §6.7: stable fixtures use illustrative grant hashes, not generated ULIDs.
use novalit_store::{Store, db::Connection};

#[test]
fn a7_report_examples() {
    for edge in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.db");
        let store = Store::open(&path).unwrap();
        let db = Connection::open(path).unwrap();
        let (name, spec, content, check, task, uri, hash, code) = if edge {
            (
                "Edge cases",
                "Import",
                "Import data.",
                "Import works",
                "Load",
                "billing://artifacts/load.txt",
                "e".repeat(64),
                "f".repeat(64),
            )
        } else {
            (
                "Billing",
                "Invoice export",
                "Invoices can be exported as a file.",
                "All rows are exported",
                "Export invoices as a file",
                "billing://artifacts/invoice-export.txt",
                "c21d48ab226a5992eec1e78ce0be68f5c3e20d622fe79c70d9aa116a6f693a88".into(),
                "d".repeat(64),
            )
        };
        db.execute_batch(&format!(r#"
            INSERT INTO projects VALUES('p','billing','{name}',NULL,NULL,'x');
            INSERT INTO specs VALUES('s','p','SPEC-001','{spec}','x');
            INSERT INTO spec_revisions VALUES('v','p','s',1,'APPROVED','{content}','x',NULL,'a','x','a','x');
            INSERT INTO requirements VALUES('r','p','v','l','REQ-001','Export is complete','Every invoice is in the file.','x','x');
            INSERT INTO criteria VALUES('c','p','r','lc','AC-001','DETERMINISTIC','{check}',NULL,NULL,'{{}}','x');
            INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,artifact_uri,artifact_hash,created_at,updated_at)
              VALUES('t','p','TASK-001','s','v','{task}','low','SUBMITTED','{uri}','old','x','x');
            INSERT INTO task_criteria VALUES('t','c');
            INSERT INTO attestations VALUES('a','p','ATT-001','t','c','old','FAIL',NULL,NULL,NULL,'a','cli',NULL,NULL,'x');
            UPDATE tasks SET artifact_hash='{hash}';
            INSERT INTO attestations VALUES('b','p','ATT-002','t','c','{hash}','PASS',NULL,NULL,NULL,'a','cli',NULL,NULL,'x');
        "#)).unwrap();
        if edge {
            db.execute_batch("
                INSERT INTO spec_revisions VALUES('v2','p','s',2,'DRAFT','','x',NULL,NULL,NULL,'a','x');
                INSERT INTO specs VALUES('s2','p','SPEC-002','Rules','x');
                INSERT INTO spec_revisions VALUES('v3','p','s2',1,'APPROVED','Keep it simple.','x',NULL,'a','x','a','x'),
                    ('v4','p','s2',2,'DRAFT','Keep it simple.','x',NULL,NULL,NULL,'a','x');
                INSERT INTO tasks(id,project_id,task_key,spec_id,spec_rev_id,title,risk,state,created_at,updated_at) VALUES
                    ('u','p','TASK-002','s','v','Check','low','READY','x','x'),
                    ('w','p','TASK-003','s','v','Publish','high','DRAFT','x','x');
                INSERT INTO task_criteria VALUES('u','c'),('w','c');
                INSERT INTO task_dependencies VALUES('w','u'),('w','t');
                UPDATE attestations SET voided_at='x',void_reason='SUPERSEDED' WHERE id='b';
            ").unwrap();
        } else {
            db.execute_batch("INSERT INTO criteria VALUES('d','p','r','ld','AC-002','EVAL','The file is easy to read',0.9,0.8,'{}','x');
                 INSERT INTO task_criteria VALUES('t','d');").unwrap();
        }
        db.execute("INSERT INTO attestations VALUES('c','p','ATT-003','t',?1,?2,'PASS',?3,NULL,NULL,'a','cli',NULL,NULL,'x')",
            (if edge{"c"}else{"d"},&hash,(!edge).then_some(0.95))).unwrap();
        db.execute("UPDATE tasks SET state='DELIVERED' WHERE id='t'", [])
            .unwrap();
        db.execute("INSERT INTO delivery_grants VALUES('g','p','GRT-001','t','v',?1,?2,'[]','AUTO',NULL,NULL,'GENESIS',?3,'2026-12-19T14:05:00.000Z')",
            (uri,hash,code)).unwrap();
        let expected = if edge {
            include_str!("golden/export-edge.md")
        } else {
            include_str!("golden/export-billing.md")
        };
        assert_eq!(store.export_markdown("billing", None).unwrap(), expected);
    }
}

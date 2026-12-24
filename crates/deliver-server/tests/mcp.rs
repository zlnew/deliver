use sha2::{Digest, Sha256};
use std::process::Command;

const BASE: &str = "8cd1ff1be0a4c2aebcebd95bc282196709f6d99a";

#[test]
fn eval_plan_pins_product_fingerprint() {
    let doc = plan();
    let section = doc
        .split_once("\n## Product fingerprint\n")
        .unwrap()
        .1
        .split("\n## ")
        .next()
        .unwrap();
    assert!(section.contains(&format!("Base commit: `{BASE}`")));
    assert!(section.contains("state of the product at pre-registration"));
    assert!(section.contains("Later product changes require a new version note"));
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let git = || {
        let mut cmd = Command::new("git");
        cmd.current_dir(&root)
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1");
        cmd
    };
    let available = git()
        .args(["cat-file", "-e", &format!("{BASE}^{{commit}}")])
        .output()
        .unwrap()
        .status
        .success();
    if !available {
        eprintln!("fingerprint recompute skipped: base commit not present (shallow checkout)");
    }
    let mut commands = section.lines().filter(|line| line.starts_with("git "));
    for (label, expected, command) in [
        (
            "Server source",
            "a2058a03b5d4bf8317289197581950089dd07ece674311187df12e0bed38ae2e",
            format!("git ls-tree -r {BASE} -- crates/deliver-server/src | sha256sum"),
        ),
        (
            "Cargo.lock",
            "c447f7000de393aedfb5250a4ef9f094eda66f4452a19dba9e97d176b5634c3a",
            format!("git show {BASE}:Cargo.lock | sha256sum"),
        ),
    ] {
        let digest = section
            .lines()
            .find_map(|l| l.strip_prefix(&format!("{label} SHA-256: `")))
            .unwrap()
            .strip_suffix('`')
            .unwrap();
        assert_eq!(digest, expected);
        let line = commands.next().unwrap();
        assert_eq!(line, command);
        if available {
            // Execute only allowlisted git arguments, never shell-evaluate Markdown.
            // Hash the exact stdout bytes in-process, including the trailing LF.
            let args = line
                .strip_prefix("git ")
                .unwrap()
                .strip_suffix(" | sha256sum")
                .unwrap();
            let output = git().args(args.split_ascii_whitespace()).output().unwrap();
            assert!(output.status.success() && !output.stdout.is_empty());
            assert_eq!(hex::encode(Sha256::digest(output.stdout)), digest);
        }
    }
    assert!(commands.next().is_none());
}

const REVISION: &str = "2025-11-25";

fn plan() -> String {
    std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/eval-plan.md"
    ))
    .unwrap_or_default()
}

#[path = "fixtures/mcp/double.rs"]
mod double;

async fn bounded<T>(future: impl Future<Output = T>) -> T {
    tokio::time::timeout(std::time::Duration::from_secs(5), future)
        .await
        .expect("call timeout")
}

#[path = "fixtures/mcp/client.rs"]
mod client;

#[tokio::test]
async fn ac_dlv_016_protocol_fixture() {
    assert!(plan().contains(&format!("MCP revision: `{REVISION}`")));
    tokio::time::timeout(std::time::Duration::from_secs(45), client::exercise())
        .await
        .expect("fixture watchdog");
}

use deliver_core::types::ActorSource;
use deliver_server::mcp::{Mapping, RESOURCES, TOOLS};
use deliver_store::{Audit, Store};
use serde_json::{Value, json};
use std::sync::Arc;

const HUMAN: Audit<'static> = Audit {
    actor: "reviewer",
    source: ActorSource::Cli,
    key: None,
};

struct Fixture {
    api: Mapping,
    db: Arc<Store>,
    _dir: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = Arc::new(Store::open(dir.path().join("consent.db")).unwrap());
        for slug in ["other", "demo"] {
            db.create_project(HUMAN, slug, "Demo", None).unwrap();
        }
        Self {
            api: Mapping::new(db.clone(), Some("demo"), "planner"),
            db,
            _dir: dir,
        }
    }

    async fn resource(&self, path: &str) -> Value {
        let (mime, text) = bounded(self.api.read(&format!("deliver://demo/{path}")))
            .await
            .unwrap();
        assert_eq!(mime, "application/json");
        let envelope: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(envelope["ok"], true);
        envelope["data"].clone()
    }

    fn events(&self) -> Value {
        self.db.list_events("demo", None, Some(200), None).unwrap()["data"]["events"].clone()
    }

    async fn call(&self, name: &str, args: Value) -> Value {
        let result = bounded(self.api.call(name, args)).await.unwrap();
        let body = &result["structuredContent"];
        assert_eq!(
            result["content"],
            json!([{"type":"text","text":body.to_string()}])
        );
        assert_eq!(result["isError"], body["ok"] == false);
        body.clone()
    }

    async fn ok(&self, name: &str, args: Value) -> Value {
        let body = self.call(name, args).await;
        assert_eq!(body["ok"], true, "{name}: {body}");
        body["data"].clone()
    }

    async fn denied(&self, name: &str, args: Value, code: &str) {
        let before = self.events();
        let body = self.call(name, args).await;
        assert_eq!(self.events(), before, "{name} mutated");
        assert_eq!(body["ok"], false);
        assert_eq!(body["error"]["code"], code, "{name}");
        if let Some(message) = match code {
            "CONFIRM_REQUIRED" => Some("Confirmation required"),
            "VALIDATION_ERROR" => Some("Invalid request"),
            _ => None,
        } {
            assert_eq!(
                body,
                json!({"ok":false,"error":{"code":code,"message":message}})
            );
        }
    }

    async fn confirmed(&self, name: &str, valid: Value, actor: &str) {
        let typed = if name == "attention_resolve" {
            "decision"
        } else {
            "rev"
        };
        for malformed in [false, true] {
            let mut args = valid.clone();
            args.as_object_mut().unwrap().remove("confirm");
            if malformed {
                args[typed] = json!([]);
                args["project"] = json!(42);
                args["extra"] = json!("private");
            }
            self.denied(name, args.clone(), "CONFIRM_REQUIRED").await;
            for confirm in [json!(false), Value::Null] {
                args["confirm"] = confirm;
                self.denied(name, args.clone(), "CONFIRM_REQUIRED").await;
            }
        }
        for wrong in [json!("true"), json!(1), json!([]), json!({})] {
            let mut args = valid.clone();
            args["confirm"] = wrong;
            self.denied(name, args, "VALIDATION_ERROR").await;
        }
        for (key, value) in [
            (typed, json!([])),
            ("project", json!(1)),
            ("extra", json!(1)),
            ("project", json!("other")),
        ] {
            let mut args = valid.clone();
            args[key] = value;
            self.denied(name, args, "VALIDATION_ERROR").await;
        }
        let before = self.events();
        let data = self.ok(name, valid.clone()).await;
        let after = self.events();
        let new = &after.as_array().unwrap()[before.as_array().unwrap().len()..];
        assert!(!new.is_empty());
        for event in new {
            assert_eq!(event["actor"], actor);
            assert_eq!(event["source"], "mcp");
        }
        assert_eq!(self.ok(name, valid.clone()).await, data);
        assert_eq!(self.events(), after);
        let mut changed = valid;
        changed["actor"] = json!("different");
        self.denied(name, changed, "IDEMPOTENCY_CONFLICT").await;
    }
}

// REQ-DLV-017 / AC-DLV-017: exercise each guard against a live, actionable target.
#[tokio::test]
async fn ac_dlv_017_confirm_first() {
    let f = Fixture::new();
    f.denied("spec_approve", json!({"rev":"wrong"}), "CONFIRM_REQUIRED")
        .await;
    f.ok(
        "spec_draft",
        json!({"project":"demo","title":"Spec","content":"Draft"}),
    )
    .await;
    for title in ["Keep", "Remove"] {
        f.ok(
            "req_upsert",
            json!({"project":"demo","spec_key":"SPEC-001","rev":1,"title":title,"body":"Required"}),
        )
        .await;
    }
    f.ok("criteria_set",json!({"project":"demo","req_key":"REQ-001","mode":"append","criteria":[{"kind":"SPEC","description":"Check"}]})).await;
    f.confirmed("req_remove",json!({"project":"demo","spec_key":"SPEC-001","rev":1,"req_key":"REQ-002","confirm":true,"idempotency_key":"remove"}),"planner").await;
    f.confirmed("spec_approve",json!({"project":"demo","spec_key":"SPEC-001","rev":1,"confirm":true,"actor":"reviewer","idempotency_key":"approve"}),"reviewer").await;
    f.denied(
        "spec_approve",
        json!({"project":"demo","spec_key":"SPEC-001","rev":1,"confirm":true}),
        "INVALID_TRANSITION",
    )
    .await;
    f.denied(
        "req_remove",
        json!({"project":"demo","spec_key":"SPEC-001","rev":1,"req_key":"REQ-001","confirm":true}),
        "INVALID_TRANSITION",
    )
    .await;
    f.ok("task_plan",json!({"project":"demo","spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Work","risk":"low","ac_keys":["AC-001"]}]})).await;
    f.db.ready_task(HUMAN, "demo", "TASK-001").unwrap();
    f.ok(
        "task_dispatch",
        json!({"project":"demo","task_keys":["TASK-001"]}),
    )
    .await;
    f.ok(
        "task_claim",
        json!({"project":"demo","task_key":"TASK-001"}),
    )
    .await;
    f.ok(
        "task_flag_ambiguity",
        json!({"project":"demo","task_key":"TASK-001","reason":"unclear"}),
    )
    .await;
    f.denied(
        "task_evaluate",
        json!({"project":"demo","task_key":"TASK-001"}),
        "INVALID_TRANSITION",
    )
    .await;
    let open = f
        .ok("attention_list", json!({"project":"demo","status":"OPEN"}))
        .await;
    assert_eq!(open["items"][0]["attention_key"], "ATN-001");
    assert_eq!(f.resource("attention?limit=1").await, open);
    f.confirmed("attention_resolve",json!({"project":"demo","attention_key":"ATN-001","decision":"CANCEL","confirm":true,"idempotency_key":"resolve"}),"planner").await;
    assert_eq!(f.resource("attention").await, json!({"items":[]}));
    // Explicit evaluation is valid only after submission, not on an open stop.
    f.ok("task_plan",json!({"project":"demo","spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Second","risk":"low","ac_keys":["AC-001"]}]})).await;
    f.db.ready_task(HUMAN, "demo", "TASK-002").unwrap();
    f.ok(
        "task_dispatch",
        json!({"project":"demo","task_keys":["TASK-002"]}),
    )
    .await;
    f.ok(
        "task_claim",
        json!({"project":"demo","task_key":"TASK-002"}),
    )
    .await;
    f.ok(
        "task_submit_artifact",
        json!({"project":"demo","task_key":"TASK-002",
        "artifact_uri":"https://example.invalid/result","artifact_hash":"c".repeat(64)}),
    )
    .await;
    let decision = f
        .ok(
            "task_evaluate",
            json!({"project":"demo","task_key":"TASK-002"}),
        )
        .await;
    assert_eq!(decision["decision"], "NEEDS_ATTENTION");
    f.denied(
        "attention_resolve",
        json!({"project":"demo","attention_key":"ATN-001","decision":"CANCEL","confirm":true}),
        "CONFLICT",
    )
    .await;
}

#[tokio::test]
async fn ac_dlv_016_closed_inputs() {
    let f = Fixture::new();
    let cases = [
        ("project_list", json!({})),
        (
            "ref_upsert",
            json!({"title":"Record","version":"1","sha256":"a".repeat(64)}),
        ),
        ("spec_draft", json!({"title":"Title","content":"Body"})),
        (
            "req_upsert",
            json!({"spec_key":"SPEC-001","rev":1,"title":"Req","body":"Body"}),
        ),
        (
            "req_remove",
            json!({"spec_key":"SPEC-001","rev":1,"req_key":"REQ-001","confirm":true}),
        ),
        (
            "criteria_set",
            json!({"req_key":"REQ-001","mode":"append","criteria":[{"kind":"SPEC","description":"Check"}]}),
        ),
        (
            "spec_approve",
            json!({"spec_key":"SPEC-001","rev":1,"confirm":true}),
        ),
        ("spec_get", json!({"spec_key":"SPEC-001"})),
        (
            "task_plan",
            json!({"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Work","risk":"low","ac_keys":["AC-001"]}]}),
        ),
        ("task_list", json!({})),
        ("task_get", json!({"task_key":"TASK-001"})),
        ("task_dispatch", json!({"task_keys":["TASK-001"]})),
        ("task_claim", json!({"task_key":"TASK-001"})),
        (
            "task_submit_artifact",
            json!({"task_key":"TASK-001","artifact_uri":"file:artifact","artifact_hash":"a".repeat(64)}),
        ),
        (
            "task_flag_ambiguity",
            json!({"task_key":"TASK-001","reason":"unclear"}),
        ),
        (
            "attest_submit",
            json!({"task_key":"TASK-001","ac_key":"AC-001","artifact_hash":"a".repeat(64),"status":"PASS"}),
        ),
        ("task_evaluate", json!({"task_key":"TASK-001"})),
        ("attention_list", json!({})),
        (
            "attention_resolve",
            json!({"attention_key":"ATN-001","decision":"CANCEL","confirm":true}),
        ),
    ];
    assert_eq!(TOOLS, cases.each_ref().map(|(name, _)| *name));
    for (name, mut args) in cases {
        if name != "project_list" {
            args["project"] = json!("demo");
        }
        args["extra"] = json!(1);
        f.denied(name, args, "VALIDATION_ERROR").await;
    }
    assert_eq!(f.api.call("task_ready", json!({})).await, Err(-32602));
    assert_eq!(f.api.call("task_get", json!([])).await, Err(-32602));
    for params in [
        json!({"decision":"REPIN_SPEC"}),
        json!({"decision":"CANCEL","to_rev":1}),
        json!({"decision":"REJECT","override":false}),
        json!({"decision":"APPROVE","override":true,"comment":" "}),
    ] {
        let mut args = json!({"project":"demo","attention_key":"ATN-001","confirm":true});
        args.as_object_mut()
            .unwrap()
            .extend(params.as_object().unwrap().clone());
        f.denied("attention_resolve", args, "VALIDATION_ERROR")
            .await;
    }
    let list = f.ok("project_list", json!({})).await;
    assert_eq!(list["projects"].as_array().unwrap().len(), 1);
    assert_eq!(list["projects"][0]["slug"], "demo");
    f.denied(
        "project_list",
        json!({"actor":"client"}),
        "VALIDATION_ERROR",
    )
    .await;
    f.denied(
        "task_list",
        json!({"project":"demo","limit":null}),
        "VALIDATION_ERROR",
    )
    .await;
}

#[tokio::test]
async fn ac_dlv_016_resources() {
    let f = Fixture::new();
    assert_eq!(
        RESOURCES,
        [
            ("deliver://{project}/overview", "application/json"),
            ("deliver://{project}/refs", "application/json"),
            ("deliver://{project}/refs/{ref_key}", "text/markdown"),
            ("deliver://{project}/specs/{spec_key}", "text/markdown"),
            ("deliver://{project}/tasks/{task_key}", "application/json"),
            ("deliver://{project}/attention", "application/json"),
            ("deliver://{project}/grants/{grant_key}", "application/json"),
        ]
    );
    for uri in [
        "deliver://other/overview",
        "deliver://demo/unknown",
        "deliver://demo/tasks/dispatch",
        "deliver://demo/overview?limit=1",
        "deliver://demo/refs?q=private",
    ] {
        assert_eq!(bounded(f.api.read(uri)).await, Err(-32002));
    }
    for hash in ["a", "b"] {
        f.ok("ref_upsert",json!({"project":"demo","title":"Reference","version":"1","sha256":hash.repeat(64),"text_excerpt":"Sample text"})).await;
    }
    f.ok(
        "spec_draft",
        json!({"project":"demo","title":"Spec","content":"First"}),
    )
    .await;
    f.ok(
        "req_upsert",
        json!({"project":"demo","spec_key":"SPEC-001","rev":1,"title":"First","body":"Deliver"}),
    )
    .await;
    f.ok("criteria_set",json!({"project":"demo","req_key":"REQ-001","mode":"append","criteria":[{"kind":"SPEC","description":"Check"}]})).await;
    f.ok(
        "spec_approve",
        json!({"project":"demo","spec_key":"SPEC-001","rev":1,"confirm":true}),
    )
    .await;
    let tree = f
        .ok(
            "spec_get",
            json!({"project":"demo","spec_key":"SPEC-001","rev":1}),
        )
        .await;
    assert_eq!(tree["reqs"][0]["criteria"][0]["ac_key"], "AC-001");
    f.ok(
        "task_plan",
        json!({"project":"demo","spec_key":"SPEC-001","rev":1,
        "tasks":[{"title":"Proof","risk":"low","ac_keys":["AC-001"]}]}),
    )
    .await;
    let list = f
        .ok(
            "task_list",
            json!({"project":"demo","state":"DRAFT","limit":1}),
        )
        .await;
    assert_eq!(list["tasks"][0]["task_key"], "TASK-001");
    f.db.ready_task(HUMAN, "demo", "TASK-001").unwrap();
    f.ok(
        "task_dispatch",
        json!({"project":"demo","task_keys":["TASK-001"]}),
    )
    .await;
    let task = json!({"project":"demo","task_key":"TASK-001"});
    f.ok("task_claim", task.clone()).await;
    f.ok(
        "task_submit_artifact",
        json!({"project":"demo","task_key":"TASK-001",
        "artifact_uri":"https://example.invalid/proof","artifact_hash":"c".repeat(64)}),
    )
    .await;
    let receipt = f
        .ok(
            "attest_submit",
            json!({"project":"demo","task_key":"TASK-001","ac_key":"AC-001",
        "artifact_hash":"c".repeat(64),"status":"PASS"}),
        )
        .await;
    assert_eq!(receipt["grant_key"], "GRT-001");
    let bundle = f.ok("task_get", task).await;
    assert_eq!(bundle["claimed_by"], "planner");
    assert_eq!(bundle["attestations"][0]["attestor"], "planner");
    assert_eq!(f.resource("tasks/TASK-001").await, bundle);
    assert_eq!(
        f.resource("grants/GRT-001").await,
        f.db.show_grant("demo", "GRT-001").unwrap()
    );
    f.ok(
        "spec_draft",
        json!({"project":"demo","spec_key":"SPEC-001","content":"Latest"}),
    )
    .await;
    let before = f.events();
    for (path, needle) in [
        ("refs/REF-001", "Sample text"),
        ("specs/SPEC-001", "Latest"),
    ] {
        let result = bounded(f.api.read(&format!("deliver://demo/{path}")))
            .await
            .unwrap();
        assert_eq!(result.0, "text/markdown");
        assert!(result.1.contains(needle));
    }
    // REST §6.7 freezes the original Markdown, not the spec_get JSON result.
    // Only generated ids, timestamps and hashes vary between fixtures.
    let latest = f
        .ok("spec_get", json!({"project":"demo","spec_key":"SPEC-001"}))
        .await;
    assert_eq!(latest["revisions"].as_array().unwrap().len(), 2);
    let req = &latest["reqs"][0];
    let ac = &req["criteria"][0];
    let expected = format!(
        r#"# Spec

~~~json
{{
  "approval_note": null,
  "approved_at": null,
  "approved_by": null,
  "content_hash": {},
  "created_at": {},
  "created_by": "planner",
  "id": {},
  "project": "demo",
  "reqs": [
    {{
      "body": "Deliver",
      "content_hash": {},
      "created_at": {},
      "criteria": [
        {{
          "ac_key": "AC-002",
          "borderline_min": null,
          "created_at": {},
          "description": "Check",
          "id": {},
          "kind": "SPEC",
          "lineage_id": {},
          "project": "demo",
          "req_key": "REQ-002",
          "rule_json": {{}},
          "threshold": null
        }}
      ],
      "id": {},
      "lineage_id": {},
      "project": "demo",
      "refs": [],
      "req_key": "REQ-002",
      "rev": 2,
      "spec_key": "SPEC-001",
      "title": "First"
    }}
  ],
  "rev": 2,
  "spec_key": "SPEC-001",
  "status": "DRAFT",
  "title": "Spec"
}}
~~~

Latest"#,
        latest["content_hash"],
        latest["created_at"],
        latest["id"],
        req["content_hash"],
        req["created_at"],
        ac["created_at"],
        ac["id"],
        ac["lineage_id"],
        req["id"],
        req["lineage_id"]
    );
    let (_, markdown) = bounded(f.api.read("deliver://demo/specs/SPEC-001"))
        .await
        .unwrap();
    assert_eq!(markdown, expected);
    assert!(!markdown.contains(r#""revisions":"#));
    let (mime, body) = bounded(f.api.read("deliver://demo/refs?limit=%31"))
        .await
        .unwrap();
    assert_eq!(mime, "application/json");
    let page: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(page["data"]["refs"].as_array().unwrap().len(), 1);
    assert!(page["data"]["refs"][0].get("text_excerpt").is_none());
    assert!(page["meta"]["next_cursor"].is_string());
    let (_, overview) = bounded(f.api.read("deliver://demo/overview"))
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&overview).unwrap()["data"],
        f.db.show_project("demo").unwrap()
    );
    assert_eq!(before, f.events());
}

#[tokio::test]
async fn ac_dlv_016_discovery() {
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        client::discovery::exercise(),
    )
    .await
    .expect("transport watchdog");
}

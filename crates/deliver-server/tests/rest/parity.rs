//! AC-DLV-019: independent store commands versus the public proxy boundary.
use super::{TOKEN, corpus_spawn};
use axum::response::IntoResponse;
use deliver_core::types::ActorSource;
use deliver_server::{
    client::{
        Args, Client, ClientConfig, ClientError,
        Operation::{self, *},
        Reply, Source,
    },
    wire::ApiError,
};
use deliver_store::{Audit, Response, Store, StoreError};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};

const P: &str = "demo";
const T: &str = "TASK-001";
const S: &str = "SPEC-001";
const HASH: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn scoped(path: &[(&'static str, &str)], body: Option<Value>) -> Args {
    Args {
        path: std::iter::once(("slug", P))
            .chain(path.iter().copied())
            .map(|(k, v)| (k, v.into()))
            .collect(),
        body,
        ..Args::default()
    }
}

// Keep all object keys, array order, domain text, states and counts. Only
// generated ULIDs (including event ids), UTC instants, nonces and digests
// may differ across DBs. Fixture-supplied artifact/reference hashes stay pinned.
fn normalize(v: &mut Value) {
    match v {
        Value::Object(o) => {
            for (k, v) in o {
                if k == "nonce" && v.is_string() {
                    *v = json!("<nonce>")
                } else {
                    normalize(v)
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(normalize),
        Value::String(s)
            if s.len() == 26
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase()) =>
        {
            *s = "<id>".into()
        }
        Value::String(s) if s.len() == 24 && s.ends_with('Z') && s.as_bytes()[10] == b'T' => {
            *s = "<utc>".into()
        }
        Value::String(s)
            if s != HASH && s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            *s = "<digest>".into()
        }
        _ => (),
    }
}

fn markdown(mut text: String) -> String {
    // Compare independently issued receipts; their timestamps, like their hashes,
    // are generated separately in the two databases.
    for (i, _) in text.clone().rmatch_indices("  Issued: ") {
        let start = i + "  Issued: ".len();
        let end = start + text[start..].find('\n').unwrap();
        let mut instant = json!(&text[start..end]);
        normalize(&mut instant);
        assert_eq!(instant, "<utc>");
        text.replace_range(start..end, "<utc>");
    }
    for (i, _) in text.clone().rmatch_indices("Code of this receipt: ") {
        let start = i + "Code of this receipt: ".len();
        assert!(
            text[start..start + 64]
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
        );
        text.replace_range(start..start + 64, "<grant>");
    }
    text
}

fn page(body: Value) -> Response {
    Response {
        body,
        status: 200,
        replayed: false,
    }
}

async fn compare(
    client: &Client,
    op: Operation,
    args: Args,
    direct: Result<Response, StoreError>,
    expected: &str,
) -> Value {
    let proxy = client.call(op, args).await;
    match (direct, proxy) {
        (Err(err), Err(ClientError::Api { status, code, .. })) => {
            let wire = ApiError::from(err).into_response();
            assert_eq!(wire.status(), status, "{op:?}");
            let bytes = axum::body::to_bytes(wire.into_body(), 4096).await.unwrap();
            let envelope: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(envelope["error"]["code"], code, "{op:?}");
            assert_eq!(code, expected, "{op:?}");
            Value::Null
        }
        (
            Ok(mut d),
            Ok(Reply::Json {
                mut data,
                meta,
                replayed,
            }),
        ) => {
            assert_eq!(d.status, 200);
            assert_eq!(replayed, d.replayed, "{op:?}");
            assert_eq!(expected, if replayed { "replay" } else { "ok" }, "{op:?}");
            // These are projections of the same command, not different policy.
            if op == AttestSubmit {
                let o = d.body["data"].as_object_mut().unwrap();
                o.remove("decision");
                o.remove("reasons");
                o.remove("next_gate");
            }
            normalize(&mut d.body["data"]);
            normalize(&mut data);
            assert_eq!(data, d.body["data"], "{op:?}");
            assert_eq!(meta, d.body["meta"], "{op:?}");
            data
        }
        (d, p) => panic!(
            "{op:?} expected {expected}, direct success={}, proxy={p:?}",
            d.is_ok()
        ),
    }
}

pub(super) async fn run() {
    let dir = tempfile::tempdir().unwrap();
    let a = Store::open(dir.path().join("direct.db")).unwrap();
    let b = Arc::new(Store::open(dir.path().join("proxy.db")).unwrap());
    let (base, server) = corpus_spawn(b.clone(), Some(TOKEN)).await;
    let client = Client::new(ClientConfig {
        base_url: base.trim_end_matches("/api/v1").into(),
        token: Some(TOKEN.into()),
        actor: Some("runner".into()),
        source: Source::Cli,
        timeout: Duration::from_secs(5),
    })
    .unwrap();
    // Keep synchronous store operations off the server runtime.
    tokio::task::spawn_blocking(move || {
        tokio::runtime::Handle::current().block_on(script(a, &b, client))
    })
    .await
    .unwrap();
    server.abort();
}

async fn script(a: Store, b: &Store, c: Client) {
    let audit = Audit {
        actor: "runner",
        source: ActorSource::Cli,
        key: None,
    };
    let keyed = Audit {
        key: Some("create-1"),
        ..audit
    };
    macro_rules! step {
        ($op:ident,$args:expr,$direct:expr,$expected:literal) => {
            compare(&c, $op, $args, $direct, $expected).await
        };
        ($op:ident,$args:expr,$direct:expr) => {
            step!($op, $args, $direct, "ok")
        };
    }
    step!(
        Doctor,
        Args::default(),
        a.doctor().map(|data| page(json!({
            "ok":true,"data":data,"meta":{"project":null,"next_cursor":null}
        })))
    );
    let create = |name: &str, key: Option<&str>| Args {
        body: Some(json!({"slug":P,"name":name})),
        idempotency_key: key.map(str::to_owned),
        ..Args::default()
    };
    step!(
        ProjectCreate,
        create("", None),
        a.create_project(audit, P, "", None),
        "VALIDATION_ERROR"
    );
    step!(
        ProjectCreate,
        create("Demo", keyed.key),
        a.create_project(keyed, P, "Demo", None)
    );
    step!(
        ProjectCreate,
        create("Demo", keyed.key),
        a.create_project(keyed, P, "Demo", None),
        "replay"
    );
    step!(
        ProjectCreate,
        create("New", keyed.key),
        a.create_project(keyed, P, "New", None),
        "IDEMPOTENCY_CONFLICT"
    );
    step!(
        ProjectCreate,
        create("Demo", None),
        a.create_project(audit, P, "Demo", None),
        "CONFLICT"
    );
    step!(
        ProjectArchive,
        scoped(&[], Some(json!({}))),
        a.archive_project(audit, P, false),
        "CONFIRM_REQUIRED"
    );
    step!(
        TaskGet,
        scoped(&[("task_key", T)], None),
        a.show_task(P, T).map(page),
        "NOT_FOUND"
    );
    let url = "https://example.invalid/hook";
    let secret = "env:DELIVER_TEST_SECRET";
    step!(
        WebhookAdd,
        scoped(
            &[],
            Some(json!({"url":url,"events":["task.delivered"],"secret_ref":secret}))
        ),
        a.add_webhook(audit, P, url, &["task.delivered"], secret)
    );
    step!(
        RefUpsert,
        scoped(
            &[],
            Some(json!({"title":"Guide","version":"1","sha256":HASH}))
        ),
        a.add_ref(audit, P, "Guide", "1", None, HASH, None)
    );
    step!(
        SpecCreate,
        scoped(
            &[],
            Some(json!({"title":"Feature","content":"Requirements"}))
        ),
        a.create_spec(audit, P, "Feature", "Requirements")
    );
    let rev = [("spec_key", S), ("rev", "1")];
    step!(
        ReqUpsert,
        scoped(
            &rev,
            Some(json!({"title":"Rule","body":"Check","ref_keys":["REF-001"]}))
        ),
        a.upsert_requirement(audit, P, S, 1, None, "Rule", "Check", Some(&["REF-001"]))
    );
    let criteria = [json!({"kind":"SPEC","description":"Works"})];
    step!(
        CriteriaSet,
        scoped(
            &[("req_key", "REQ-001")],
            Some(json!({"mode":"append","criteria":criteria}))
        ),
        a.set_criteria(audit, P, "REQ-001", "append", &criteria)
    );
    let tasks = [
        json!({"title":"First","risk":"low","ac_keys":["AC-001"]}),
        json!({"title":"Next","risk":"low","ac_keys":["AC-001"],"depends_on":[T]}),
    ];
    let plan = || scoped(&[], Some(json!({"spec_key":S,"rev":1,"tasks":tasks})));
    step!(
        TaskPlan,
        plan(),
        a.plan_tasks(audit, P, S, 1, &tasks),
        "SPEC_NOT_APPROVED"
    );
    step!(
        SpecApprove,
        scoped(&rev, Some(json!({"confirm":true}))),
        a.approve_spec(audit, P, S, 1, true, None)
    );
    step!(TaskPlan, plan(), a.plan_tasks(audit, P, S, 1, &tasks));
    let task = |key: &str, body| scoped(&[("task_key", key)], Some(body));
    let second = "TASK-002";
    step!(
        TaskReady,
        task(second, json!({})),
        a.ready_task(audit, P, second),
        "DEPENDENCY_UNMET"
    );
    step!(TaskReady, task(T, json!({})), a.ready_task(audit, P, T));
    step!(
        TaskDispatch,
        scoped(&[], Some(json!({"task_keys":[T]}))),
        a.dispatch_tasks(audit, P, &[T])
    );
    step!(
        TaskClaim,
        task(T, json!({})),
        a.claim_task(audit, P, T, None)
    );
    let artifact = json!({"artifact_uri":"git:abc","artifact_hash":HASH});
    step!(
        TaskSubmitArtifact,
        task(T, artifact.clone()),
        a.submit_artifact(audit, P, T, &artifact)
    );
    let receipt = json!({"ac_key":"AC-001","artifact_hash":HASH,"status":"PASS"});
    let result = step!(
        AttestSubmit,
        task(T, receipt.clone()),
        a.attest(audit, P, T, &receipt)
    );
    assert_eq!(result["grant_key"], "GRT-001");
    step!(
        TaskReady,
        task(second, json!({})),
        a.ready_task(audit, P, second)
    );
    step!(
        TaskDispatch,
        scoped(&[], Some(json!({"task_keys":[second]}))),
        a.dispatch_tasks(audit, P, &[second])
    );
    step!(
        TaskClaim,
        task(second, json!({})),
        a.claim_task(audit, P, second, None)
    );
    // Tasks already claimed when the flow is saved keep the old workflow.
    let steps = |next: &str| json!({"start":"write","steps":{"write":{"do":"Write it.","minutes":5,"makes":"artifact","next":{"ok":next}}}});
    step!(
        FlowGet,
        scoped(&[], None),
        a.show_flow(P, None).map(page),
        "NOT_FOUND"
    );
    step!(
        FlowSet,
        scoped(&[], Some(json!({"flow":steps("nowhere")}))),
        a.set_flow(audit, P, &steps("nowhere")),
        "VALIDATION_ERROR"
    );
    let saved = step!(
        FlowSet,
        scoped(&[], Some(json!({"flow":steps("decide")}))),
        a.set_flow(audit, P, &steps("decide"))
    );
    assert_eq!(saved["version"], 1);
    let idle = step!(StepNext, scoped(&[], None), a.next(audit, P, &[]));
    assert_eq!(idle, json!({"task_key":null,"waiting":[]}));
    let token = "a".repeat(32);
    step!(
        StepBeat,
        task(second, json!({"take":token})),
        a.beat(audit, P, second, &token, None),
        "TAKEN_BY_OTHER"
    );
    let done = json!({"take":token,"answer":"ok"});
    step!(
        StepDone,
        task(second, done.clone()),
        a.done(audit, P, second, &done),
        "TAKEN_BY_OTHER"
    );

    step!(
        TaskFlagAmbiguity,
        task(second, json!({"reason":"unclear"})),
        a.flag_ambiguity(audit, P, second, "unclear")
    );
    step!(
        WebhookFlush,
        scoped(&[], Some(json!({}))),
        a.flush_webhooks(audit, P, false)
    );

    // Each side must consume its own opaque cursor, not the other DB's id.
    let (mut left, mut right) = (None, None);
    for key in [T, second] {
        let mut args = scoped(&[], None);
        args.query.push(("limit", "1".into()));
        if let Some(cursor) = right {
            args.query.push(("cursor", cursor));
        }
        let mut d = a
            .list_tasks(P, None, None, None, Some(1), left.as_deref())
            .unwrap();
        let mut p = c.call(TaskList, args).await.unwrap().envelope();
        normalize(&mut d);
        normalize(&mut p);
        assert_eq!(d["data"], p["data"]);
        assert_eq!(d["data"]["tasks"][0]["task_key"], key);
        assert_eq!(d["data"]["tasks"].as_array().unwrap().len(), 1);
        left = d["meta"]["next_cursor"].as_str().map(str::to_owned);
        right = p["meta"]["next_cursor"].as_str().map(str::to_owned);
        assert_eq!(left.is_some(), key == T);
        assert_eq!(right.is_some(), key == T);
    }
    let Reply::Markdown(md) = c.call(ExportMarkdown, scoped(&[], None)).await.unwrap() else {
        panic!("markdown")
    };
    assert!(md.contains("Code of this receipt: "));
    assert_eq!(markdown(a.export_markdown(P, None).unwrap()), markdown(md));
    // Compare projections through HTTP and independently read both stores.
    macro_rules! snapshot {
        ($op:ident, $args:expr, $method:ident($($arg:expr),*)) => {
            let mut direct = a.$method(P, $($arg),*).unwrap();
            let mut remote = b.$method(P, $($arg),*).unwrap();
            normalize(&mut direct);
            normalize(&mut remote);
            assert_eq!(direct, remote, stringify!($method));
            assert_eq!(direct["meta"]["next_cursor"], Value::Null);
            step!($op, $args, Ok(page(direct)));
        };
    }
    snapshot!(
        TaskList,
        scoped(&[], None),
        list_tasks(None, None, None, None, None)
    );
    snapshot!(SpecList, scoped(&[], None), list_specs(None, None, None));
    snapshot!(GrantList, scoped(&[], None), list_grants(None, None, None));
    for k in [T, second] {
        let mut args = scoped(&[("task_key", k)], None);
        args.query.push(("include_voided", "true".into()));
        snapshot!(AttestList, args, list_attestations(k, true, None, None));
    }
    snapshot!(
        AttentionList,
        scoped(&[], None),
        list_attention(None, None, None)
    );
    snapshot!(EventList, scoped(&[], None), list_events(None, None, None));
    snapshot!(WebhookList, scoped(&[], None), list_webhooks(50, None));
    snapshot!(
        WebhookOutbox,
        scoped(&[], None),
        list_outbox(None, 50, None)
    );
    assert!(
        !a.list_outbox(P, None, 50, None).unwrap()["data"]["outbox"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

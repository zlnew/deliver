//! AC-DLV-021/022/027: inspect the actual wire, independently of the sender.
#[path = "support/hook_tls.rs"]
mod hook_tls;
#[path = "support/hook_receiver.rs"]
mod receiver;
use deliver_core::types::{ActorSource, AttentionDecision};
use deliver_server::webhooks::*;
use deliver_store::{Audit, ResolveRequest, Store};
use hmac::{Hmac, KeyInit, Mac};
use receiver::{Hit, Receiver, Reply};
use serde_json::{Value, json};
use sha2::Sha256;
use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};
use time::OffsetDateTime;
use tokio::time::timeout;

const CLI: Audit<'static> = Audit {
    actor: "operator",
    source: ActorSource::Cli,
    key: None,
};
const SECRET: &str = "test-secret-0000";
const LIMIT: Duration = Duration::from_secs(30);
struct Fixture {
    db: Arc<Store>,
    clock: Arc<AtomicI64>,
    _dir: tempfile::TempDir,
}
impl Fixture {
    fn new(url: &str, events: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let clock = Arc::new(AtomicI64::new(OffsetDateTime::now_utc().unix_timestamp()));
        let time = clock.clone();
        let db = Store::open(dir.path().join("test.db"))
            .unwrap()
            .with_clock(move || {
                OffsetDateTime::from_unix_timestamp(time.load(Ordering::SeqCst)).unwrap()
            });
        db.create_project(CLI, "one", "one", None).unwrap();
        db.add_webhook(CLI, "one", url, events, "env:HOOK_KEY")
            .unwrap();
        Self {
            db: Arc::new(db),
            clock,
            _dir: dir,
        }
    }
    fn now(&self) -> i64 {
        self.clock.load(Ordering::SeqCst)
    }
    fn advance(&self, n: i64) {
        self.clock.fetch_add(n, Ordering::SeqCst);
    }
    fn rows(&self) -> Vec<Value> {
        self.db.list_outbox("one", None, 200, None).unwrap()["data"]["outbox"]
            .as_array()
            .unwrap()
            .clone()
    }
    fn deliver(&self) {
        let db = &self.db;
        db.create_spec(CLI, "one", "test", "intent").unwrap();
        db.upsert_requirement(CLI, "one", "SPEC-001", 1, None, "R", "B", None)
            .unwrap();
        db.set_criteria(
            CLI,
            "one",
            "REQ-001",
            "append",
            &[json!({"kind":"HUMAN","description":"review"})],
        )
        .unwrap();
        db.approve_spec(CLI, "one", "SPEC-001", 1, true, None)
            .unwrap();
        db.plan_tasks(CLI,"one","SPEC-001",1,&[json!({"title":"test","risk":"low","ac_keys":["AC-001"],"depends_on":[],"description":"test","target_uri":"urn:test"})]).unwrap();
        let key = "TASK-001";
        db.ready_task(CLI, "one", key).unwrap();
        db.dispatch_tasks(CLI, "one", &[key]).unwrap();
        db.claim_task(CLI, "one", key, None).unwrap();
        db.submit_artifact(
            CLI,
            "one",
            key,
            &json!({"artifact_uri":"urn:test","artifact_hash":"a".repeat(64)}),
        )
        .unwrap();
        db.evaluate_task(CLI, "one", key).unwrap();
        db.resolve_attention(
            CLI,
            "one",
            "ATN-001",
            ResolveRequest {
                decision: AttentionDecision::Approve,
                confirm: true,
                override_flag: None,
                comment: None,
                to_rev: None,
                ac_keys: None,
            },
        )
        .unwrap();
    }
}

fn config(rx: &Receiver) -> WebhookConfig {
    WebhookConfig {
        extra_root_certs_der: vec![rx.root.clone()],
        secret_lookup: Arc::new(|name| (name == "HOOK_KEY").then(|| SECRET.to_owned())),
        poll_interval: Duration::from_secs(120),
        ..WebhookConfig::default()
    }
}
fn verify(hit: &Hit, now: i64) {
    hit.assert_webhook_headers(&[SECRET, "test-token-0000"]);
    assert_eq!(hit.line, "POST /hook HTTP/1.1\r\n");
    let h = &hit.headers;
    assert_eq!(h["content-type"], "application/json");
    assert!(!h.contains_key("authorization") && !h.contains_key("x-deliver-actor"));
    let ts = &h["x-deliver-timestamp"];
    assert!(now.abs_diff(ts.parse::<i64>().unwrap()) <= 300);
    let sig = h["x-deliver-signature"].strip_prefix("sha256=").unwrap();
    assert_eq!(sig, sig.to_lowercase());
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(&[ts.as_bytes(), b".", &hit.body].concat());
    mac.verify_slice(&hex::decode(sig).unwrap()).unwrap();
}

#[tokio::test]
async fn ac_dlv_022_raw_body() {
    timeout(LIMIT, async {
        let mut rx = Receiver::start(vec![Reply::Status(500), Reply::Status(201)]).await;
        let f = Fixture::new(&rx.url, &["grant.issued", "task.delivered"]);
        f.deliver();
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        let rows = f.rows();
        assert_eq!(rows.len(), 2);
        f.db.flush_webhooks(CLI, "one", false).unwrap();
        drain(&f.db, "one", &client, &cfg, || f.now())
            .await
            .unwrap();
        assert_eq!(f.rows()[0]["attempts"], 1);
        assert_eq!(f.rows()[0]["status"], "PENDING");
        assert_eq!(f.rows()[1]["status"], "SENT");
        f.advance(5);
        drain(&f.db, "one", &client, &cfg, || f.now())
            .await
            .unwrap();
        assert!(f.rows().iter().all(|row| row["status"] == "SENT"));
        let hits = [
            rx.hits.try_recv().unwrap(),
            rx.hits.try_recv().unwrap(),
            rx.hits.try_recv().unwrap(),
        ];
        let history = f.db.list_events("one", None, None, None).unwrap();
        let grant = f.db.show_grant("one", "GRT-001").unwrap();
        let mut seen = HashSet::new();
        for (index, hit) in hits.iter().enumerate() {
            verify(hit, f.now());
            let row = &rows[index % 2];
            let id = &hit.headers["x-deliver-delivery"];
            assert_eq!(id, row["id"].as_str().unwrap());
            assert_eq!(seen.insert(id), index < 2);
            let mut event = history["data"]["events"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["event_id"] == row["event_id"])
                .unwrap()
                .clone();
            assert_eq!(hit.headers["x-deliver-event"], event["type"]);
            event["grant"] = grant.clone();
            assert_exact_message(&f, &row["event_id"], &hit.body);
            assert_eq!(serde_json::from_slice::<Value>(&hit.body).unwrap(), event);
        }
        assert_eq!(hits[0].body, hits[2].body);
        for name in ["x-deliver-timestamp", "x-deliver-signature"] {
            assert_ne!(hits[0].headers[name], hits[2].headers[name]);
        }
    })
    .await
    .unwrap();
}

// REST §6.8: reconstruct from the outbox id without loading the history.
fn assert_exact_message(f: &Fixture, event_id: &Value, bytes: &[u8]) {
    let page =
        f.db.search_events(
            "one",
            deliver_store::EventFilter {
                event_id: Some(event_id.as_str().unwrap()),
                ..Default::default()
            },
            None,
            None,
        )
        .unwrap();
    assert_eq!(page["meta"]["next_cursor"], Value::Null);
    assert_eq!(page["data"]["events"].as_array().unwrap().len(), 1);
    let mut expected = page["data"]["events"][0].clone();
    assert_eq!(expected["event_id"], *event_id);
    assert_eq!(expected.as_object().unwrap().len(), 8);
    if matches!(
        expected["type"].as_str(),
        Some("grant.issued" | "task.delivered")
    ) {
        let key = expected["payload"]["grant_key"].as_str().unwrap();
        expected["grant"] = f.db.show_grant("one", key).unwrap();
    }
    assert!(!bytes.contains(&b'\n'));
    assert_eq!(serde_json::from_slice::<Value>(bytes).unwrap(), expected);
}

#[tokio::test]
async fn a8_non_grant_message_is_the_event_alone() {
    timeout(LIMIT, async {
        let mut rx = Receiver::start(vec![Reply::Status(200)]).await;
        let f = Fixture::single(&rx);
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        assert_eq!(f.attempt(&client, &cfg).await.sent, 1);
        let hit = rx.hits.try_recv().unwrap();
        assert_exact_message(&f, &f.rows()[0]["event_id"], &hit.body);
    })
    .await
    .unwrap();
}

impl Fixture {
    fn single(rx: &Receiver) -> Self {
        Self::new(&rx.url, &["webhook.added"])
    }
    async fn attempt(&self, client: &reqwest::Client, cfg: &WebhookConfig) -> DrainReport {
        drain(&self.db, "one", client, cfg, || self.now())
            .await
            .unwrap()
    }
    fn failed(&self, attempt: u8, delay: i64) {
        let row = &self.rows()[0];
        assert_eq!(row["status"], "PENDING");
        assert_eq!(row["attempts"], attempt);
        assert!(row["lease_until"].is_null());
        assert_eq!(row["last_error"], "delivery failed");
        let due = OffsetDateTime::parse(
            row["next_attempt_at"].as_str().unwrap(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        assert_eq!(due.unix_timestamp(), self.now() + delay);
    }
    async fn wait(&self, status: &str) {
        timeout(Duration::from_secs(5), async {
            while self.rows()[0]["status"] != status {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap()
    }
    fn change_url(&self, url: &str) {
        rusqlite::Connection::open(self.db.path().unwrap())
            .unwrap()
            .execute("UPDATE webhooks SET url=?", [url])
            .unwrap();
    }
}

#[tokio::test]
async fn retry_then_dead_and_reset() {
    timeout(LIMIT, async {
        let rx = Receiver::start(
            (0..6)
                .map(|i| Reply::Status(if i % 2 == 0 { 403 } else { 500 }))
                .collect(),
        )
        .await;
        let f = Fixture::single(&rx);
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        for (i, delay) in [5, 30, 120, 600, 3600].into_iter().enumerate() {
            let report = f.attempt(&client, &cfg).await;
            assert_eq!((report.sent, report.failed, report.dead), (0, 1, 0));
            f.failed(i as u8 + 1, delay);
            f.advance(delay - 1);
            assert_eq!(f.attempt(&client, &cfg).await.failed, 0);
            f.advance(1);
        }
        let report = f.attempt(&client, &cfg).await;
        assert_eq!((report.failed, report.dead), (1, 1));
        assert_eq!(f.rows()[0]["status"], "DEAD");
        assert_eq!(f.rows()[0]["attempts"], 6);
        assert_eq!(rx.connections(), 6);
        assert_eq!(
            flush_and_drain(&f.db, "one", &client, &cfg, true)
                .await
                .unwrap()
                .sent,
            1
        );
        assert_eq!(f.rows()[0]["attempts"], 1);
        let mut rx = rx;
        for _ in 0..7 {
            rx.hits
                .try_recv()
                .unwrap()
                .assert_webhook_headers(&[SECRET, "test-token-0000"]);
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn redirects_and_transport_failures() {
    timeout(LIMIT, async {
        let target = Receiver::start(vec![]).await;
        let mut rx = Receiver::start(
            [302, 307, 308]
                .map(|s| Reply::Redirect(s, target.url.clone()))
                .into(),
        )
        .await;
        let mut cfg = config(&rx);
        cfg.extra_root_certs_der.push(target.root.clone());
        assert_eq!(cfg.send_timeout, Duration::from_secs(10));
        let client = build_webhook_client(&cfg).unwrap();
        for _ in 0..3 {
            let f = Fixture::single(&rx);
            assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
            f.failed(1, 5);
            rx.hits.try_recv().unwrap();
            assert_eq!(target.connections(), 0);
        }
        let untrusted = Receiver::start(vec![]).await;
        let f = Fixture::single(&untrusted);
        assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
        f.failed(1, 5);
        assert_eq!(untrusted.connections(), 1);
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://{}/hook", socket.local_addr().unwrap());
        drop(socket);
        let f = Fixture::new(&url, &["webhook.added"]);
        assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
        f.failed(1, 5);
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn whole_request_deadline() {
    timeout(LIMIT, async {
        let mut rx = Receiver::start(vec![Reply::Drip, Reply::DripBody, Reply::DripBody]).await;
        let mut cfg = config(&rx);
        cfg.send_timeout = Duration::from_millis(450);
        let f = Fixture::single(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
        rx.hits.try_recv().unwrap();
        f.failed(1, 5);

        // Only the client probe consumes a body. Both reqwest timeouts cover
        // header acquisition; only a total timeout survives steady body reads.
        let response = client.post(&rx.url).send().await.unwrap();
        assert!(response.bytes().await.unwrap_err().is_timeout());
        let probe = rx.hits.try_recv().unwrap();
        assert!(probe.body.is_empty());
        f.advance(5);
        assert_eq!(f.attempt(&client, &cfg).await.sent, 1);
        verify(&rx.hits.try_recv().unwrap(), f.now());
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn fail_closed_and_resolve_each_attempt() {
    timeout(LIMIT, async {
        let mut rx = Receiver::start(vec![]).await;
        let mut cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        let f = Fixture::single(&rx);
        let secret = cfg.secret_lookup.clone();
        cfg.secret_lookup = Arc::new(|_| None);
        assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
        f.failed(1, 5);
        f.advance(5);
        cfg.secret_lookup = Arc::new(|_| Some(String::new()));
        assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
        f.failed(2, 30);
        cfg.secret_lookup = secret;
        let plain = rx.url.replace("https:", "http:");
        assert!(
            f.db.add_webhook(CLI, "one", &plain, &["*"], "env:HOOK_KEY")
                .is_err()
        );
        f.change_url(&plain);
        f.advance(30);
        assert_eq!(f.attempt(&client, &cfg).await.failed, 1);
        f.failed(3, 120);
        assert_eq!(rx.connections(), 0);
        f.change_url(&rx.url);
        f.advance(120);
        assert_eq!(f.attempt(&client, &cfg).await.sent, 1);
        verify(&rx.hits.try_recv().unwrap(), f.now());
        let disabled = Fixture::single(&rx);
        disabled
            .db
            .remove_webhook(CLI, "one", "WH-001", true)
            .unwrap();
        assert_eq!(
            flush_and_drain(&disabled.db, "one", &client, &cfg, true)
                .await
                .unwrap()
                .sent,
            0
        );
        assert_eq!(disabled.rows()[0]["status"], "DEAD");
        assert_eq!(rx.connections(), 1);
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn offline_then_explicit() {
    timeout(LIMIT, async {
        let rx = Receiver::start(vec![]).await;
        let f = Fixture::new(&rx.url, &["task.delivered"]);
        let handle =
            WebhookWorker::spawn(f.db.clone(), config(&rx), WebhookMode::Disabled).unwrap();
        assert!(handle.is_none());
        f.deliver();
        assert_eq!(f.rows()[0]["status"], "PENDING");
        assert_eq!(rx.connections(), 0);
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        assert_eq!(
            flush_and_drain(&f.db, "one", &client, &cfg, false)
                .await
                .unwrap()
                .sent,
            1
        );
        assert_eq!(rx.connections(), 1);
        assert_eq!(f.rows()[0]["status"], "SENT");
        let mut rx = rx;
        verify(&rx.hits.try_recv().unwrap(), f.now());
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn lease_restart_and_competing_drain() {
    timeout(LIMIT, async {
        let gate = Arc::new(tokio::sync::Notify::new());
        let mut rx = Receiver::start(vec![Reply::Hold(gate.clone())]).await;
        let f = Fixture::single(&rx);
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        let worker = WebhookWorker::spawn(f.db.clone(), config(&rx), WebhookMode::Enabled)
            .unwrap()
            .unwrap();
        let first = rx.hits.recv().await.unwrap();
        verify(&first, f.now());
        assert_eq!(f.rows()[0]["status"], "DELIVERING");
        // The receiver has not answered. An independent writer must still get the lock.
        let path = f.db.path().unwrap().to_owned();
        timeout(
            Duration::from_secs(2),
            tokio::task::spawn_blocking(move || {
                Store::open(path)
                    .unwrap()
                    .create_project(CLI, "two", "two", None)
                    .unwrap();
            }),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(f.attempt(&client, &cfg).await.sent, 0);
        assert_eq!(rx.connections(), 1);
        worker.shutdown().await.unwrap();
        gate.notify_one();
        f.advance(59);
        assert_eq!(f.attempt(&client, &cfg).await.sent, 0);
        f.advance(1);
        let (a, b) = tokio::join!(f.attempt(&client, &cfg), f.attempt(&client, &cfg));
        assert_eq!(a.sent + b.sent, 1);
        let second = rx.hits.try_recv().unwrap();
        verify(&second, f.now());
        assert_eq!(
            first.headers["x-deliver-delivery"],
            second.headers["x-deliver-delivery"]
        );
        assert_eq!(first.body, second.body);
        assert_eq!(rx.connections(), 2);
        assert_eq!(f.rows()[0]["attempts"], 2);
    })
    .await
    .unwrap()
}

#[derive(Clone, Default)]
struct Capture(Arc<std::sync::Mutex<Vec<u8>>>);
impl std::io::Write for Capture {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn daemon_flush_signals_without_credential_leaks() {
    use deliver_server::{
        auth::ServerConfig,
        routes::{AppState, api_router},
        wire::boundary_router,
    };
    const TOKEN: &str = "test-token-0000";
    timeout(LIMIT, async {
        let logs = Capture::default();
        let output = logs.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(move || output.clone())
            .with_max_level(tracing::Level::TRACE)
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);
        tracing::trace!("capture started");
        let mut rx = Receiver::start(vec![Reply::Status(500)]).await;
        let f = Fixture::single(&rx);
        let worker = WebhookWorker::spawn(f.db.clone(), config(&rx), WebhookMode::Enabled)
            .unwrap()
            .unwrap();
        let first = rx.hits.recv().await.unwrap();
        f.wait("PENDING").await;
        f.failed(1, 5);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = ServerConfig::new(addr, Some(TOKEN.into())).unwrap();
        let state = AppState::new(f.db.clone()).with_webhook_signal(worker.notifier());
        let router = boundary_router(server, api_router(state));
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let hooks = format!("http://{addr}/api/v1/projects/one/webhooks");
        let flush = || {
            client
                .post(format!("{hooks}/flush"))
                .json(&json!({"retry_dead":false}))
        };
        assert_eq!(flush().send().await.unwrap().status(), 401);
        assert_eq!(
            client
                .delete(format!("{hooks}/WH-001"))
                .bearer_auth(TOKEN)
                .json(&json!({"confirm":false}))
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            flush()
                .bearer_auth(TOKEN)
                .header("x-deliver-actor", "operator")
                .send()
                .await
                .unwrap()
                .status(),
            200
        );
        f.wait("SENT").await;
        let second = rx.hits.try_recv().unwrap();
        verify(&first, f.now());
        verify(&second, f.now());
        worker.shutdown().await.unwrap();
        task.abort();

        let corrupt = Fixture::single(&rx);
        corrupt.change_url(&format!(
            "{}?key=query-marker",
            rx.url
                .replace("https://", "https://user-marker:pass-marker@")
        ));
        let cfg = config(&rx);
        let sender = build_webhook_client(&cfg).unwrap();
        assert_eq!(corrupt.attempt(&sender, &cfg).await.failed, 1);
        assert_eq!(rx.connections(), 2);
        let log = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
        assert!(log.contains("capture started"));
        for forbidden in [
            SECRET,
            TOKEN,
            "query-marker",
            "user-marker",
            "pass-marker",
            &first.headers["x-deliver-signature"][7..],
            &second.headers["x-deliver-signature"][7..],
        ] {
            assert!(!log.contains(forbidden), "sensitive trace data");
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn no_partial_grant_and_archived_project_wakeup() {
    timeout(LIMIT, async {
        let mut rx = Receiver::start(vec![]).await;
        let f = Fixture::new(&rx.url, &["task.delivered", "project.archived"]);
        f.db.write(
            deliver_store::Request {
                slug: "one",
                method: "POST",
                route: "/test",
                path: json!({"slug":"one"}),
                body: json!({}),
                audit: CLI,
            },
            |w| {
                w.event(
                    "task.delivered",
                    "TASK-001",
                    &json!({"grant_key":"GRT-099"}),
                )?;
                Ok(Value::Null)
            },
        )
        .unwrap();
        let mut cfg = config(&rx);
        cfg.batch_size = 1;
        let worker = WebhookWorker::spawn(f.db.clone(), cfg, WebhookMode::Enabled)
            .unwrap()
            .unwrap();
        timeout(Duration::from_secs(5), async {
            while f.rows()[0]["last_error"].is_null() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        f.failed(1, 5);
        assert_eq!(rx.connections(), 0);
        f.db.archive_project(CLI, "one", true).unwrap();
        worker.signal();
        let hit = timeout(Duration::from_secs(5), rx.hits.recv())
            .await
            .unwrap()
            .unwrap();
        verify(&hit, f.now());
        assert_eq!(hit.headers["x-deliver-event"], "project.archived");
        worker.shutdown().await.unwrap();
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn drops_unbounded_response_after_headers() {
    timeout(LIMIT, async {
        let closed = Arc::new(tokio::sync::Notify::new());
        let rx = Receiver::start(vec![
            Reply::Endless(closed.clone()),
            Reply::Marker("ignored"),
        ])
        .await;
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        let f = Fixture::single(&rx);
        let result = timeout(Duration::from_secs(2), f.attempt(&client, &cfg)).await;
        assert!(result.is_ok(), "drain waited for the response body");
        assert_eq!(result.unwrap().sent, 1);
        assert!(
            timeout(Duration::from_secs(2), closed.notified())
                .await
                .is_ok(),
            "response socket remained open"
        );
        assert_eq!(Fixture::single(&rx).attempt(&client, &cfg).await.sent, 1);
        let mut rx = rx;
        for _ in 0..2 {
            verify(&rx.hits.try_recv().unwrap(), f.now());
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn stale_completion_is_skipped_not_sent() {
    timeout(LIMIT, async {
        let gate = Arc::new(tokio::sync::Notify::new());
        let mut rx = Receiver::start(vec![Reply::Hold(gate.clone()), Reply::Status(200)]).await;
        let cfg = config(&rx);
        let client = build_webhook_client(&cfg).unwrap();
        let f = Fixture::single(&rx);
        let mut first = std::pin::pin!(f.attempt(&client, &cfg));
        let original = tokio::select! {
            hit=rx.hits.recv()=>hit.unwrap(),
            _=&mut first=>panic!("first send completed before release"),
        };
        assert_eq!(f.rows()[0]["status"], "DELIVERING");
        f.advance(60);
        let winner = f.attempt(&client, &cfg).await;
        assert_eq!((winner.sent, winner.skipped), (1, 0));
        let replay = rx.hits.try_recv().unwrap();
        verify(&original, f.now());
        verify(&replay, f.now());
        assert_eq!(
            original.headers["x-deliver-delivery"],
            replay.headers["x-deliver-delivery"]
        );
        let committed = f.rows();
        assert_eq!(committed.len(), 1);
        assert_eq!(committed[0]["status"], "SENT");
        assert_eq!(committed[0]["attempts"], 2);
        assert_eq!(committed[0]["id"], original.headers["x-deliver-delivery"]);
        gate.notify_one();
        let stale = first.await;
        assert_eq!((stale.skipped, stale.sent, stale.failed), (1, 0, 0));
        assert_eq!(rx.connections(), 2);
        assert_eq!(f.rows(), committed);
    })
    .await
    .unwrap()
}

//! AC-DLV-022/027. One process-global subscriber, installed before any
//! transport callsite can cache its interest. No other test shares this binary.
#[path = "support/hook_tls.rs"]
mod hook_tls;
#[path = "support/hook_receiver.rs"]
mod receiver;

use deliver_core::types::ActorSource;
use deliver_server::{
    auth::ServerConfig,
    routes::{AppState, api_router},
    webhooks::{WebhookConfig, WebhookMode, WebhookWorker, build_webhook_client, drain},
    wire::boundary_router,
};
use deliver_store::{Audit, Store};
use receiver::{Receiver, Reply};
use serde_json::json;
use std::{
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};
use time::OffsetDateTime;
use tokio::{
    net::TcpListener,
    sync::Notify,
    time::{sleep, timeout},
};

const TOKEN: &str = "test-api-token-0000";
const SECRET: &str = "test-secret-0001";
const ROTATED: &str = "test-secret-0002";
const MARKER: &str = "test-response-marker";
const CHILD: &str = "DELIVER_TEST_PROXY_CHILD";
const LIMIT: Duration = Duration::from_secs(30);

#[tokio::test]
async fn webhook_transport_isolation() {
    if std::env::var_os(CHILD).is_some() {
        timeout(LIMIT, capture()).await.unwrap();
        return;
    }

    // Rust 2024 process-wide env writes would be unsafe alongside the test
    // harness. Give this binary a private environment instead; the parent
    // owns the recording proxy and its environment never changes.
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", proxy.local_addr().unwrap());
    let mut cmd = Command::new(std::env::current_exe().unwrap());
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        cmd.env(key, &url);
    }
    let mut child = cmd
        .env_remove("NO_PROXY")
        .env_remove("no_proxy")
        .env(CHILD, "1")
        .arg("webhook_transport_isolation")
        .arg("--nocapture")
        .spawn()
        .unwrap();
    let mut connections = 0;
    let status = timeout(LIMIT, async {
        loop {
            tokio::select! {
                biased;
                request = proxy.accept() => {
                    drop(request.unwrap());
                    connections += 1;
                }
                _ = sleep(Duration::from_millis(10)) => {
                    if let Some(status) = child.try_wait().unwrap() {
                        break status;
                    }
                }
            }
        }
    })
    .await;
    if status.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    assert_eq!(connections, 0, "webhook connected to a system proxy");
    assert!(status.unwrap().success(), "isolated trace scenario failed");
}

#[derive(Clone, Default)]
struct Logs(Arc<Mutex<Vec<u8>>>);
impl std::io::Write for Logs {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn config(rx: &Receiver, secret: &'static str) -> WebhookConfig {
    WebhookConfig {
        secret_lookup: Arc::new(move |name| (name == "HOOK_KEY").then(|| secret.to_owned())),
        extra_root_certs_der: vec![rx.root.clone()],
        poll_interval: Duration::from_secs(120),
        send_timeout: Duration::from_millis(500),
        batch_size: 1,
    }
}

async fn capture() {
    let logs = Logs::default();
    let output = logs.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || output.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .finish();
    tracing::subscriber::set_global_default(subscriber).unwrap();
    tracing::trace!("capture started");

    let target = Receiver::start(vec![]).await;
    let untrusted = Receiver::start(vec![]).await;
    let mut rx = Receiver::start(vec![
        Reply::Status(500),
        Reply::Redirect(302, target.url.clone()),
        Reply::Redirect(307, target.url.clone()),
        Reply::Hold(Arc::new(Notify::new())),
        Reply::Marker(MARKER),
        Reply::DripBody,
        Reply::Endless(Arc::new(Notify::new())),
        Reply::Drip,
    ])
    .await;
    let url = format!("{}/path-marker", rx.url);
    let tmp = tempfile::tempdir().unwrap();
    let clock = Arc::new(AtomicI64::new(OffsetDateTime::now_utc().unix_timestamp()));
    let ticks = clock.clone();
    let db = Arc::new(
        Store::open(tmp.path().join("test.db"))
            .unwrap()
            .with_clock(move || {
                OffsetDateTime::from_unix_timestamp(ticks.load(Ordering::SeqCst)).unwrap()
            }),
    );
    let audit = Audit {
        actor: "operator",
        source: ActorSource::Cli,
        key: None,
    };
    db.create_project(audit, "one", "one", None).unwrap();
    db.add_webhook(audit, "one", &url, &["webhook.added"], "env:HOOK_KEY")
        .unwrap();
    let set_url = |url: &str| {
        rusqlite::Connection::open(db.path().unwrap())
            .unwrap()
            .execute("UPDATE webhooks SET url=?", [url])
            .unwrap();
    };
    let row = || db.list_outbox("one", None, 5, None).unwrap()["data"]["outbox"][0].clone();
    let now = || clock.load(Ordering::SeqCst);
    let mut cfg = config(&rx, SECRET);
    cfg.extra_root_certs_der.push(target.root.clone());
    let sender = build_webhook_client(&cfg).unwrap();
    // 500, two redirect statuses, timeout, untrusted TLS, refused port.
    let refused = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let refused_url = format!("https://{}/path-marker", refused.local_addr().unwrap());
    drop(refused);
    for (i, destination) in [&url, &url, &url, &url, &untrusted.url, &refused_url]
        .into_iter()
        .enumerate()
    {
        set_url(destination);
        let report = drain(&db, "one", &sender, &cfg, now).await.unwrap();
        assert_eq!((report.failed, report.dead), (1, usize::from(i == 5)));
        assert_eq!(row()["attempts"], i + 1);
        clock.fetch_add(3600, Ordering::SeqCst);
    }
    assert_eq!(row()["status"], "DEAD");
    assert_eq!(rx.connections(), 4);
    assert_eq!(untrusted.connections(), 1);
    assert_eq!(target.connections(), 0);

    set_url(&url);
    let worker = WebhookWorker::spawn(db.clone(), config(&rx, ROTATED), WebhookMode::Enabled)
        .unwrap()
        .unwrap();
    let state = AppState::new(db.clone()).with_webhook_signal(worker.notifier());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = ServerConfig::new(addr, Some(TOKEN.into())).unwrap();
    let router = boundary_router(server, api_router(state));
    let api = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let local = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let flush = format!("http://{addr}/api/v1/projects/one/webhooks/flush");
    let response = local
        .post(flush)
        .bearer_auth(TOKEN)
        .json(&json!({"retry_dead":true}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    timeout(Duration::from_secs(5), async {
        while row()["status"] != "SENT" {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(row()["attempts"], 1);
    worker.shutdown().await.unwrap();
    api.abort();
    assert_eq!(rx.connections(), 5);

    // Fresh project so each rejected case still has a pending delivery.
    db.create_project(audit, "two", "two", None).unwrap();
    db.add_webhook(audit, "two", &url, &["webhook.added"], "env:HOOK_KEY")
        .unwrap();
    let mut missing = config(&rx, SECRET);
    missing.secret_lookup = Arc::new(|_| None);
    let plain = url.replace("https:", "http:");
    let corrupt = format!(
        "{}?key=query-marker",
        url.replace("https://", "https://user-marker:pass-marker@")
    );
    for (dest, config) in [(&url, &missing), (&plain, &cfg), (&corrupt, &cfg)] {
        set_url(dest);
        assert_eq!(
            drain(&db, "two", &sender, config, now)
                .await
                .unwrap()
                .failed,
            1
        );
        clock.fetch_add(3600, Ordering::SeqCst);
    }
    assert_eq!(rx.connections(), 5);
    // Include early body cancellation and a partial status line in the
    // capture, not just complete responses and the stalled receiver.
    set_url(&url);
    assert_eq!(drain(&db, "two", &sender, &cfg, now).await.unwrap().sent, 1);
    for (slug, sent) in [("three", 1), ("four", 0)] {
        db.create_project(audit, slug, slug, None).unwrap();
        db.add_webhook(audit, slug, &url, &["webhook.added"], "env:HOOK_KEY")
            .unwrap();
        let report = drain(&db, slug, &sender, &cfg, now).await.unwrap();
        assert_eq!((report.sent, report.failed), (sent, 1 - sent));
    }
    assert_eq!(rx.connections(), 8);
    let log = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(log.contains("capture started"));
    for value in [
        TOKEN,
        SECRET,
        ROTATED,
        MARKER,
        "path-marker",
        "query-marker",
        "user-marker",
        "pass-marker",
        "sha256=",
    ] {
        assert!(!log.contains(value), "sensitive trace output");
    }
    assert!(!log.to_ascii_lowercase().contains("authorization"));
    for _ in 0..8 {
        let hit = rx.hits.try_recv().unwrap();
        hit.assert_webhook_headers(&[SECRET, ROTATED, TOKEN]);
        assert_eq!(hit.line, "POST /hook/path-marker HTTP/1.1\r\n");
        assert!(!hit.body.is_empty());
        assert!(!hit.headers.contains_key("authorization"));
        let signature = &hit.headers["x-deliver-signature"];
        assert!(!log.contains(signature.strip_prefix("sha256=").unwrap()));
    }
}

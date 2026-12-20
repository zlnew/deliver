//! Test-only served-build launcher (TASK-019, for P6; P7 reruns it
//! against `deliver serve`). Included via `#[path]` by serve/events/assets
//! test binaries.
use deliver_core::types::ActorSource;
use deliver_server::{
    assets::UiMode, auth::ServerConfig, events::SseConfig, routes::AppState, serve_router,
};
use deliver_store::{Audit, Store};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::{net::TcpListener, task::JoinHandle};

pub const TOKEN: &str = "test-token-0000";

pub fn audit() -> Audit<'static> {
    Audit {
        actor: "local",
        source: ActorSource::Cli,
        key: None,
    }
}

pub struct Launched {
    pub base: String,
    pub authority: String,
    handle: Option<JoinHandle<()>>,
}

impl Launched {
    pub fn stop(&mut self) {
        if let Some(handle) = self.handle.take() {
            handle.abort();
        }
    }
}

impl Drop for Launched {
    fn drop(&mut self) {
        self.stop();
    }
}

pub async fn launch_with(store: Arc<Store>, sse: SseConfig, ui: UiMode) -> (Launched, PathBuf) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let path = store.path().map(PathBuf::from).unwrap_or_default();
    let config = ServerConfig::new(addr, Some(TOKEN.into())).unwrap();
    let router = serve_router(config, AppState::new(store), sse, ui);
    let handle = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    (
        Launched {
            base: format!("http://{addr}"),
            authority: addr.to_string(),
            handle: Some(handle),
        },
        path,
    )
}

pub async fn launch(store: Arc<Store>) -> Launched {
    launch_with(
        store,
        SseConfig {
            poll_interval: Duration::from_millis(20),
            heartbeat: Duration::from_millis(50),
            buffer: 64,
            send_timeout: Duration::from_secs(2),
            max_streams: 64,
        },
        UiMode::Enabled,
    )
    .await
    .0
}

pub fn temp_db() -> (tempfile::TempDir, PathBuf, Arc<Store>) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("deliver.db");
    let store = Arc::new(Store::open(&path).unwrap());
    (dir, path, store)
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap()
}

/// Client for streaming responses: no total timeout, tests impose
/// per-chunk deadlines themselves.
pub fn streaming_client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}

pub async fn post_json(
    client: &reqwest::Client,
    url: &str,
    body: serde_json::Value,
) -> (u16, serde_json::Value) {
    let res = client
        .post(url)
        .bearer_auth(TOKEN)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    let value: serde_json::Value = res.json().await.unwrap();
    (status, value)
}

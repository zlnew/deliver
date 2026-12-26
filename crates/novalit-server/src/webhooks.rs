//! REST §5. Only committed, project-scoped leases reach the network.
//! Direct and daemon delivery share the same sequential claim/send/CAS path.
use hmac::{Hmac, KeyInit, Mac};
use novalit_core::types::ActorSource;
use novalit_store::{Audit, Store, StoreError, outbox::Delivery};
use reqwest::{Certificate, Client, Url, redirect};
use sha2::Sha256;
use std::{sync::Arc, time::Duration};
use time::OffsetDateTime;
use tokio::{
    sync::{Notify, oneshot},
    task::{JoinHandle, spawn_blocking},
};

pub type SecretLookup = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

pub struct WebhookConfig {
    pub send_timeout: Duration,
    /// Private-CA/test seam only. Never populated from HTTP or the environment.
    pub extra_root_certs_der: Vec<Vec<u8>>,
    pub secret_lookup: SecretLookup,
    pub poll_interval: Duration,
    /// Maximum claims per project per daemon pass.
    pub batch_size: usize,
}

impl Default for WebhookConfig {
    fn default() -> Self {
        Self {
            send_timeout: Duration::from_secs(10),
            extra_root_certs_der: Vec::new(),
            secret_lookup: Arc::new(|name| std::env::var(name).ok()),
            poll_interval: Duration::from_secs(1),
            batch_size: 32,
        }
    }
}

pub fn build_webhook_client(cfg: &WebhookConfig) -> Result<Client, reqwest::Error> {
    let roots = cfg
        .extra_root_certs_der
        .iter()
        .map(|der| Certificate::from_der(der))
        .collect::<Result<Vec<_>, _>>()?;
    Client::builder()
        .tls_backend_rustls()
        .tls_certs_merge(roots)
        .https_only(true)
        .redirect(redirect::Policy::none())
        .no_proxy()
        .retry(reqwest::retry::never())
        .timeout(cfg.send_timeout)
        .user_agent(concat!("novalit-webhook/", env!("CARGO_PKG_VERSION")))
        .build()
}

#[derive(Debug, Default)]
pub struct DrainReport {
    pub sent: usize,
    /// All unsuccessful attempts, including those now dead.
    pub failed: usize,
    pub dead: usize,
    /// Lease lost before CAS.
    pub skipped: usize,
}

async fn blocking<T: Send + 'static>(
    store: &Arc<Store>,
    op: impl Fn(&Store) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, StoreError> {
    let db = store.clone();
    // The store deliberately fails fast on concurrent writers. Bound
    // contention retries, especially for CAS after an accepted request.
    spawn_blocking(move || {
        for delay in [2, 5, 10, 20, 40] {
            match op(&db) {
                Err(StoreError::Busy) => std::thread::sleep(Duration::from_millis(delay)),
                result => return result,
            }
        }
        op(&db)
    })
    .await
    .map_err(|_| StoreError::InvalidData)?
}

fn body(db: &Store, slug: &str, row: &mut Delivery) -> Option<Vec<u8>> {
    let event = &mut row.event;
    if matches!(event["type"].as_str()?, "task.delivered" | "grant.issued") {
        let grant = db
            .show_grant(slug, event["payload"]["grant_key"].as_str()?)
            .ok()?;
        event["grant"] = grant;
    }
    serde_json::to_vec(event).ok()
}

async fn send(
    client: &Client,
    cfg: &WebhookConfig,
    row: &Delivery,
    bytes: Vec<u8>,
    timestamp: i64,
) -> Option<bool> {
    let url = Url::parse(&row.url).ok()?;
    if url.scheme() != "https"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let name = row.secret_ref.strip_prefix("env:")?;
    let secret = (cfg.secret_lookup)(name).filter(|s| !s.is_empty())?;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).ok()?;
    let timestamp = timestamp.to_string();
    mac.update(timestamp.as_bytes());
    mac.update(b".");
    mac.update(&bytes);
    let signature = format!("sha256={}", hex::encode(mac.finalize().into_bytes()));
    // Never expose transport errors (which can include URLs), or read a response body.
    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("X-NovaLit-Event", row.event["type"].as_str()?)
        .header("X-NovaLit-Delivery", &row.id)
        .header("X-NovaLit-Timestamp", timestamp)
        .header("X-NovaLit-Signature", signature)
        .body(bytes)
        .send()
        .await
        .ok()?;
    Some(response.status().is_success())
}

/// Drain one bounded batch. The clock is sampled per send, independently of
/// the store's transaction clock, which owns all lease and retry decisions.
pub async fn drain(
    store: &Arc<Store>,
    slug: &str,
    client: &Client,
    cfg: &WebhookConfig,
    now: impl Fn() -> i64,
) -> Result<DrainReport, StoreError> {
    let mut report = DrainReport::default();
    for _ in 0..cfg.batch_size.max(1) {
        let project = slug.to_owned();
        let claim = blocking(store, move |db| {
            let Some(mut row) = db.claim_delivery(&project)? else {
                return Ok(None);
            };
            let bytes = body(db, &project, &mut row);
            Ok(Some((row, bytes)))
        })
        .await?;
        let Some((row, bytes)) = claim else { break };
        let success = match bytes {
            Some(bytes) => send(client, cfg, &row, bytes, now()).await == Some(true),
            None => false,
        };
        let project = slug.to_owned();
        let result = blocking(store, move |db| {
            db.complete_delivery(&project, &row.id, &row.lease_token, success)?;
            // A hook disabled in flight can also go DEAD. Observe, don't
            // reproduce the store's transition rules.
            if success {
                return Ok(false);
            }
            Ok(db.read_connection()?.query_row(
                "SELECT status='DEAD' FROM webhook_outbox WHERE id=?",
                [&row.id],
                |r| r.get::<_, bool>(0),
            )?)
        })
        .await;
        match result {
            Ok(_) if success => report.sent += 1,
            Ok(dead) => {
                report.failed += 1;
                report.dead += usize::from(dead);
            }
            Err(StoreError::Conflict) => report.skipped += 1,
            Err(e) => return Err(e),
        }
    }
    Ok(report)
}

fn unix_seconds() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

/// Explicit CLI flush is available even when background delivery is disabled.
pub async fn flush_and_drain(
    store: &Arc<Store>,
    slug: &str,
    client: &Client,
    cfg: &WebhookConfig,
    retry_dead: bool,
) -> Result<DrainReport, StoreError> {
    let project = slug.to_owned();
    blocking(store, move |db| {
        db.flush_webhooks(
            Audit {
                actor: "cli",
                source: ActorSource::Cli,
                key: None,
            },
            &project,
            retry_dead,
        )
    })
    .await?;
    let mut total = DrainReport::default();
    loop {
        let batch = drain(store, slug, client, cfg, unix_seconds).await?;
        total.sent += batch.sent;
        total.failed += batch.failed;
        total.dead += batch.dead;
        total.skipped += batch.skipped;
        if batch.sent + batch.failed + batch.skipped < cfg.batch_size.max(1) {
            return Ok(total);
        }
    }
}

pub enum WebhookMode {
    Disabled,
    Enabled,
}
pub struct WebhookWorker;
pub struct WorkerHandle {
    wake: Arc<Notify>,
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl WorkerHandle {
    pub fn signal(&self) {
        self.wake.notify_one()
    }
    pub fn notifier(&self) -> Arc<Notify> {
        self.wake.clone()
    }
    /// Cancel in-flight HTTP; any uncompleted lease expires in the store.
    pub async fn shutdown(self) -> Result<(), tokio::task::JoinError> {
        let _ = self.stop.send(());
        self.task.await
    }
}

async fn pass(store: &Arc<Store>, client: &Client, cfg: &WebhookConfig) -> Result<(), StoreError> {
    // list_projects excludes archived projects, including their final
    // project.archived notification. Discover slugs only; claim decides due.
    let projects = blocking(store, |db| {
        let db = db.read_connection()?;
        let mut stmt = db.prepare(
            "SELECT DISTINCT p.slug FROM projects p JOIN webhooks h ON h.project_id=p.id",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })
    .await?;
    for slug in projects {
        if drain(store, &slug, client, cfg, unix_seconds)
            .await
            .is_err()
        {
            tracing::warn!("webhook drain unavailable");
        }
    }
    Ok(())
}

impl WebhookWorker {
    pub fn spawn(
        store: Arc<Store>,
        cfg: WebhookConfig,
        mode: WebhookMode,
    ) -> Result<Option<WorkerHandle>, reqwest::Error> {
        if matches!(mode, WebhookMode::Disabled) {
            return Ok(None);
        }
        let client = build_webhook_client(&cfg)?;
        let wake = Arc::new(Notify::new());
        let signal = wake.clone();
        let (stop, mut stopped) = oneshot::channel();
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = &mut stopped => break,
                    result = pass(&store, &client, &cfg) => if result.is_err() {
                        tracing::warn!("webhook poll unavailable");
                    }
                }
                tokio::select! {
                    _ = &mut stopped => break,
                    _ = signal.notified() => {},
                    _ = tokio::time::sleep(cfg.poll_interval.max(Duration::from_millis(1))) => {},
                }
            }
        });
        Ok(Some(WorkerHandle { wake, stop, task }))
    }
}

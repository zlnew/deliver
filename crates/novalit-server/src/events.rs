//! Durable SSE stream (REST §4): replay persisted events after an
//! exclusive cursor, then tail by polling the store so events written
//! by any other connection/process appear without in-process
//! notification. Cursor validation happens before the response head,
//! so an unknown or foreign cursor is the JSON error envelope, never
//! a stream that errors later.
use crate::routes::{AppState, QueryParams, blocking, check_slug, internal, validation};
use crate::wire::ApiError;
use axum::{
    Router,
    body::Body,
    extract::State,
    http::HeaderMap,
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::get,
};
use novalit_store::Store;
use serde_json::Value;
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio::sync::{Semaphore, mpsc};
use tokio_stream::{StreamExt, wrappers::ReceiverStream};

/// Bounds for one SSE stream. Defaults: poll the store every 250 ms,
/// `: keepalive` every 15 s, at most 16 buffered frames per stream
/// (a send that stays blocked longer than `send_timeout` drops that
/// slow client), and at most 64 concurrent streams (over the cap the
/// existing `INTERNAL_ERROR` envelope is returned; the REST status
/// table has no 503/429 code).
#[derive(Clone, Debug)]
pub struct SseConfig {
    pub poll_interval: Duration,
    pub heartbeat: Duration,
    pub buffer: usize,
    pub send_timeout: Duration,
    pub max_streams: usize,
}

impl Default for SseConfig {
    fn default() -> Self {
        Self {
            poll_interval: Duration::from_millis(250),
            heartbeat: Duration::from_secs(15),
            buffer: 16,
            send_timeout: Duration::from_secs(5),
            max_streams: 64,
        }
    }
}

#[derive(Clone)]
struct Inner {
    store: Arc<Store>,
    config: SseConfig,
    permits: Arc<Semaphore>,
}

/// SSE routes with injected bounds, merged by the serve composer.
/// `AppState` is unchanged; the store is taken from it.
pub fn events_router(state: AppState, config: SseConfig) -> Router {
    let permits = Arc::new(Semaphore::new(config.max_streams.max(1)));
    Router::new()
        .route("/api/v1/events", get(stream_events))
        .with_state(Inner {
            store: state.store,
            config,
            permits,
        })
}

async fn fetch_page(store: Arc<Store>, slug: &str, since: Option<&str>) -> Option<Vec<Value>> {
    let slug = slug.to_owned();
    let since = since.map(str::to_owned);
    let result = tokio::task::spawn_blocking(move || {
        store.list_events(&slug, since.as_deref(), Some(200), None)
    })
    .await
    .ok()?;
    let envelope = result.ok()?;
    envelope["data"]["events"].as_array().cloned()
}

async fn stream_events(
    State(inner): State<Inner>,
    headers: HeaderMap,
    query: QueryParams,
) -> Result<Response, ApiError> {
    query.ensure_only(&["project", "since"])?;
    let project = query
        .opt("project")?
        .map(str::to_owned)
        .ok_or_else(validation)?;
    check_slug(&project)?;
    let since = query.opt("since")?.map(str::to_owned);
    let last_id = crate::auth::single(&headers, "last-event-id")
        .map_err(|_| validation())?
        .map(str::to_owned);
    // Last-Event-ID wins over since; both absent replays from the start.
    let last_id = last_id.filter(|id| !id.is_empty());
    let now = last_id.is_none() && since.as_deref() == Some("now");
    let mut cursor = last_id.or(since).filter(|_| !now);

    // Validate project and cursor BEFORE any stream headers: the store
    // probe answers NOT_FOUND for an unknown project and
    // VALIDATION_ERROR for an unknown, malformed, or foreign cursor.
    let store = inner.store.clone();
    let probe_slug = project.clone();
    let probe_cursor = cursor.clone();
    let page = blocking(move || {
        store.search_events(
            &probe_slug,
            novalit_store::EventFilter {
                since: probe_cursor.as_deref(),
                order: now.then_some("desc"),
                ..Default::default()
            },
            Some(1),
            None,
        )
    })
    .await?;
    let start = if now {
        cursor = page["data"]["events"][0]["event_id"]
            .as_str()
            .map(str::to_owned);
        Some(match &cursor {
            Some(id) => format!("id: {id}\n\n"),
            None => "id:\n\n".to_owned(),
        })
    } else {
        None
    };

    let permit = inner
        .permits
        .clone()
        .try_acquire_owned()
        .map_err(|_| internal())?;

    let (sender, receiver) = mpsc::channel::<Result<Event, Infallible>>(inner.config.buffer.max(1));
    let config = inner.config.clone();
    let producer_store = inner.store.clone();
    tokio::spawn(async move {
        let _permit = permit;
        let mut cursor = cursor;
        'outer: loop {
            if sender.is_closed() {
                break;
            }
            let Some(events) =
                fetch_page(producer_store.clone(), &project, cursor.as_deref()).await
            else {
                break;
            };
            if events.is_empty() {
                tokio::time::sleep(config.poll_interval).await;
                continue;
            }
            for event in events {
                if sender.is_closed() {
                    break 'outer;
                }
                let (Some(id), Some(kind), Some(data)) = (
                    event.get("event_id").and_then(Value::as_str),
                    event.get("type").and_then(Value::as_str),
                    serde_json::to_string(&event).ok(),
                ) else {
                    break 'outer;
                };
                let frame = Event::default().id(id).event(kind).data(data);
                match tokio::time::timeout(config.send_timeout, sender.send(Ok(frame))).await {
                    Ok(Ok(())) => {}
                    _ => break 'outer,
                }
                cursor = Some(id.to_owned());
            }
        }
    });

    let response = Sse::new(ReceiverStream::new(receiver))
        .keep_alive(
            KeepAlive::new()
                .interval(inner.config.heartbeat)
                .text("keepalive"),
        )
        .into_response();
    // Prefix the body before polling the stream (even a keepalive must come second).
    Ok(match start {
        None => response,
        Some(frame) => response.map(|body| {
            Body::from_stream(tokio_stream::once(Ok(frame.into())).chain(body.into_data_stream()))
        }),
    })
}

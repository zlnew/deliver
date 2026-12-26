//! Delivery transports and HTTP clients.

pub mod assets;
pub mod auth;
pub mod client;
#[cfg(test)]
#[path = "../tests/support/client.rs"]
mod client_tests;
pub mod events;
pub mod mcp;
pub mod routes;
pub mod webhooks;
pub mod wire;

pub use assets::{UiMode, serve_router};
pub use events::SseConfig;

/// Both HTTP transports have long-lived event streams. Finish those bodies
/// on shutdown so Axum can drain ordinary requests, including writes.
pub async fn serve_http(
    listener: tokio::net::TcpListener,
    router: axum::Router,
    worker: Option<webhooks::WorkerHandle>,
    shutdown: impl Future<Output = ()>,
) -> std::io::Result<()> {
    use axum::{body::Body, http::header, middleware, response::Response};
    use futures_util::StreamExt;
    use std::time::Duration;

    let (stop, mut stopped) = tokio::sync::watch::channel(());
    let streams = stopped.clone();
    let router = router.layer(middleware::map_response(move |response: Response| {
        let mut streams = streams.clone();
        async move {
            if response
                .headers()
                .get(header::CONTENT_TYPE)
                .is_some_and(|v| v.as_bytes().starts_with(b"text/event-stream"))
            {
                response.map(|body| {
                    Body::from_stream(body.into_data_stream().take_until(async move {
                        let _ = streams.changed().await;
                    }))
                })
            } else {
                response
            }
        }
    }));
    let server = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = stopped.changed().await;
        })
        .into_future();
    tokio::pin!(server);
    tokio::select! {
        result = &mut server => return result,
        _ = shutdown => drop(stop),
    }
    let drain = async {
        let (result, _) = tokio::join!(server, async {
            if let Some(worker) = worker {
                let _ = worker.shutdown().await;
            }
        });
        result
    };
    // A client can stop reading or leave a request body unfinished.
    tokio::time::timeout(Duration::from_millis(2400), drain)
        .await
        .unwrap_or(Ok(()))
}

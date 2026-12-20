use super::{Mapping, Session};
use crate::auth::{self, ServerConfig};
use axum::{
    Router,
    extract::Request,
    http::{Method, StatusCode},
    middleware::{self, Next},
    response::Response,
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};

/// Mount against the same address as the validated listener configuration.
/// The outer REST boundary owns authority, origin, and bearer enforcement.
pub fn mcp_http_router(mapping: Mapping, config: ServerConfig) -> Router {
    let options = StreamableHttpServerConfig::default()
        .disable_allowed_hosts()
        .disable_allowed_origins()
        .with_legacy_session_mode(true);
    let service: StreamableHttpService<Session, LocalSessionManager> = StreamableHttpService::new(
        move || Ok(Session::new(mapping.clone())),
        Default::default(),
        options,
    );
    Router::new()
        .route_service("/mcp", service)
        .route_layer(middleware::from_fn(headers))
        .layer(middleware::from_fn_with_state(
            std::sync::Arc::new(config),
            auth::guard,
        ))
}

async fn headers(mut req: Request, next: Next) -> Result<Response, StatusCode> {
    let session =
        auth::single(req.headers(), "mcp-session-id").map_err(|_| StatusCode::BAD_REQUEST)?;
    let version =
        auth::single(req.headers(), "mcp-protocol-version").map_err(|_| StatusCode::BAD_REQUEST)?;
    if version.is_some_and(|v| v != "2025-11-25")
        || (session.is_some() && version.is_none())
        || (req.method() != Method::POST && session.is_none())
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    // Never propagate credentials into SDK extensions or diagnostics.
    req.headers_mut().remove(axum::http::header::AUTHORIZATION);
    if !req.headers().contains_key("mcp-session-id") {
        // The SDK also supports a newer sessionless discovery lifecycle.
        // Only this contract's initialize may arrive without a session.
        let (parts, body) = req.into_parts();
        let bytes = axum::body::to_bytes(body, 4 * 1024 * 1024)
            .await
            .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
        let msg: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_REQUEST)?;
        if msg["method"] != "initialize" {
            return Err(StatusCode::BAD_REQUEST);
        }
        req = Request::from_parts(parts, bytes.into());
    }
    Ok(next.run(req).await)
}

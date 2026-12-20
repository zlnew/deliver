//! Embedded web assets (REST §3.11) and the serve composer.
//!
//! Only the explicit manifest below is public: `/`, the web manifest
//! and service worker are revalidated (`no-cache` + strong ETag/304),
//! icons and content-hashed JS/CSS are immutable. There is no SPA
//! fallback: unknown paths and asset misses are 404. `--no-ui`
//! (`UiMode::Disabled`) omits every manifest route. The embedded
//! `ui/dist/` directory is committed build output; a missing or stale
//! hashed filename fails loudly here (no fallback).
use crate::{
    auth::ServerConfig,
    events::{SseConfig, events_router},
    routes::{AppState, api_router},
    wire::boundary_router,
};
use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use include_dir::{Dir, include_dir};
use sha2::{Digest, Sha256};

static DIST: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../ui/dist");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UiMode {
    Enabled,
    Disabled,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CachePolicy {
    Revalidated,
    Immutable,
}

struct AssetDef {
    route: &'static str,
    file: &'static str,
    content_type: &'static str,
    cache: CachePolicy,
}

const JS_FILE: &str = "assets/94f4a57771f5af86dc8249745b0556c0138de88f2e953ef954ba5376acfd8ef3.js";
const CSS_FILE: &str =
    "assets/d7750801d03dbb15c6053779c4231d2f5275df995879f42a415ca04ea8a65937.css";

const MANIFEST: &[AssetDef] = &[
    AssetDef {
        route: "/",
        file: "index.html",
        content_type: "text/html; charset=utf-8",
        cache: CachePolicy::Revalidated,
    },
    AssetDef {
        route: "/manifest.webmanifest",
        file: "manifest.webmanifest",
        content_type: "application/manifest+json",
        cache: CachePolicy::Revalidated,
    },
    AssetDef {
        route: "/sw.js",
        file: "sw.js",
        content_type: "text/javascript",
        cache: CachePolicy::Revalidated,
    },
    AssetDef {
        route: "/icons/192.v2.png",
        file: "icons/192.v2.png",
        content_type: "image/png",
        cache: CachePolicy::Immutable,
    },
    AssetDef {
        route: "/icons/512.v2.png",
        file: "icons/512.v2.png",
        content_type: "image/png",
        cache: CachePolicy::Immutable,
    },
    AssetDef {
        route: "/assets/94f4a57771f5af86dc8249745b0556c0138de88f2e953ef954ba5376acfd8ef3.js",
        file: JS_FILE,
        content_type: "text/javascript",
        cache: CachePolicy::Immutable,
    },
    AssetDef {
        route: "/assets/d7750801d03dbb15c6053779c4231d2f5275df995879f42a415ca04ea8a65937.css",
        file: CSS_FILE,
        content_type: "text/css; charset=utf-8",
        cache: CachePolicy::Immutable,
    },
];

fn plain_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        "Not Found\n",
    )
        .into_response()
}

fn cache_value(policy: CachePolicy) -> &'static str {
    match policy {
        CachePolicy::Revalidated => "no-cache",
        CachePolicy::Immutable => "public, max-age=31536000, immutable",
    }
}

fn etag_for(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut etag = String::with_capacity(66);
    etag.push('"');
    etag.push_str(&hex::encode(digest));
    etag.push('"');
    etag
}

fn if_none_match_matches(headers: &HeaderMap, etag: &str) -> bool {
    let Ok(Some(value)) = crate::auth::single(headers, "if-none-match") else {
        return false;
    };
    value
        .split(',')
        .map(str::trim)
        .any(|candidate| candidate == "*" || candidate == etag)
}

async fn asset_handler(State(mode): State<UiMode>, headers: HeaderMap, uri: Uri) -> Response {
    if mode == UiMode::Disabled {
        return plain_not_found();
    }
    let Some(def) = MANIFEST.iter().find(|def| def.route == uri.path()) else {
        return plain_not_found();
    };
    let Some(file) = DIST.get_file(def.file) else {
        return plain_not_found();
    };
    let bytes = file.contents();
    let etag = etag_for(bytes);
    let cache = cache_value(def.cache);
    if if_none_match_matches(&headers, &etag) {
        let Ok(etag_value) = HeaderValue::from_str(&etag) else {
            return plain_not_found();
        };
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::NOT_MODIFIED;
        let headers = response.headers_mut();
        headers.insert(header::ETAG, etag_value);
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
        return response;
    }
    let Ok(etag_value) = HeaderValue::from_str(&etag) else {
        return plain_not_found();
    };
    let mut response = Response::new(Body::from(bytes.to_vec()));
    *response.status_mut() = StatusCode::OK;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(def.content_type),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(header::ETAG, etag_value);
    response
}

/// Public asset routes only; everything else 404s (no SPA fallback).
pub fn assets_router(mode: UiMode) -> Router {
    Router::new()
        .route("/", get(asset_handler))
        .route("/manifest.webmanifest", get(asset_handler))
        .route("/sw.js", get(asset_handler))
        .route("/icons/192.v2.png", get(asset_handler))
        .route("/icons/512.v2.png", get(asset_handler))
        .route("/assets/{file}", get(asset_handler))
        .with_state(mode)
}

/// Outermost serve layer: every `/api/*` response (success, error
/// envelope, health, and the SSE stream head) is `no-store`; unknown
/// non-API paths collapse to the small plain 404.
async fn api_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_owned();
    let is_api = path == "/api" || path.starts_with("/api/");
    let mut response = next.run(req).await;
    if is_api {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        response
    } else if response.status() == StatusCode::NOT_FOUND {
        plain_not_found()
    } else {
        response
    }
}

/// Full served build: REST API + durable SSE + embedded assets behind
/// the existing boundary (Host/Origin/bearer/key checks unchanged),
/// with the API `no-store` layer outermost.
pub fn serve_router(config: ServerConfig, state: AppState, sse: SseConfig, ui: UiMode) -> Router {
    let inner = api_router(state.clone())
        .merge(events_router(state, sse))
        .merge(assets_router(ui));
    boundary_router(config, inner).layer(middleware::from_fn(api_headers))
}

//! REST §6.9: only manifest entries are public, never build metadata or variants.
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
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use include_dir::{Dir, include_dir};
use serde::Deserialize;

#[cfg(test)]
mod tests;

static DIST: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../ui/dist");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UiMode {
    Enabled,
    Disabled,
}

#[derive(Deserialize)]
struct Manifest {
    // Compatibility until UI cut-over: the legacy probe uses a blob worker
    // blocked by §6.9. Only the new build emits top-level "csp":"strict".
    // Remove this field and make the CSP unconditional at cut-over.
    csp: Option<String>,
    files: Vec<Asset>,
}

#[derive(Deserialize)]
struct Representation {
    sha256: String,
    size: usize,
}

#[derive(Deserialize)]
struct Asset {
    path: String,
    cache: Option<String>,
    #[serde(flatten)]
    identity: Representation,
    br: Option<Representation>,
    gzip: Option<Representation>,
}

impl Asset {
    fn route(&self) -> String {
        if self.path == "index.html" {
            "/".into()
        } else {
            format!("/{}", self.path)
        }
    }

    fn immutable(&self) -> bool {
        let versioned = self
            .path
            .strip_prefix("icons/")
            .and_then(|s| s.strip_suffix(".png"))
            .and_then(|s| s.rsplit_once(".v"))
            .is_some_and(|(_, v)| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()));
        (self.path.starts_with("assets/") || versioned)
            && matches!(self.cache.as_deref(), None | Some("immutable"))
    }

    fn mime(&self) -> Option<&'static str> {
        Some(match self.path.rsplit_once('.')?.1 {
            "html" => "text/html; charset=utf-8",
            "js" => "text/javascript",
            "css" => "text/css; charset=utf-8",
            "webmanifest" => "application/manifest+json",
            "png" => "image/png",
            "svg" => "image/svg+xml",
            "ico" => "image/x-icon",
            _ => return None,
        })
    }
}

fn plain_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        "Not Found\n",
    )
        .into_response()
}

// RFC 9110 qvalue as thousandths; reject malformed elements, not the whole list.
fn quality(param: &str) -> Option<u16> {
    let (key, value) = param.trim().split_once('=')?;
    if !key.eq_ignore_ascii_case("q") {
        return None;
    }
    let (whole, frac) = value.split_once('.').unwrap_or((value, ""));
    if frac.len() > 3 || !frac.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let q = frac.bytes().fold(0u16, |n, b| n * 10 + u16::from(b - b'0'));
    match whole {
        "0" => Some(q * 10u16.pow(3 - frac.len() as u32)),
        "1" if q == 0 => Some(1000),
        _ => None,
    }
}

fn choose(headers: &HeaderMap, has_br: bool, has_gzip: bool) -> Option<&'static str> {
    let (mut br, mut gzip, mut identity, mut wildcard) = (None, None, None, None);
    for value in headers.get_all(header::ACCEPT_ENCODING) {
        for item in value.as_bytes().split(|b| *b == b',') {
            let Ok(item) = std::str::from_utf8(item) else {
                continue;
            };
            let (name, q) = match item.split_once(';') {
                Some((name, param)) => {
                    let Some(q) = quality(param) else { continue };
                    (name, q)
                }
                None => (item, 1000),
            };
            let slot = match name.trim().to_ascii_lowercase().as_str() {
                "br" => &mut br,
                "gzip" | "x-gzip" => &mut gzip,
                "identity" => &mut identity,
                "*" => &mut wildcard,
                _ => continue,
            };
            slot.get_or_insert(q);
        }
    }
    // max_by_key picks the last tie. Implicit identity ranks below even q=0.001.
    [
        (
            "identity",
            true,
            identity.or_else(|| (wildcard != Some(0)).then_some(1)),
        ),
        ("gzip", has_gzip, gzip.or(wildcard)),
        ("br", has_br, br.or(wildcard)),
    ]
    .into_iter()
    .filter(|(_, exists, q)| *exists && q.unwrap_or(0) > 0)
    .max_by_key(|(_, _, q)| *q)
    .map(|(name, _, _)| name)
}

fn if_none_match_matches(headers: &HeaderMap, etag: &str) -> bool {
    let values = headers.get_all(header::IF_NONE_MATCH);
    if values.iter().count() == 1
        && values
            .iter()
            .next()
            .is_some_and(|v| v.as_bytes().trim_ascii() == b"*")
    {
        return true;
    }
    let mut matched = false;
    for value in values {
        let mut rest = value.as_bytes();
        while !rest.is_empty() {
            rest = rest.trim_ascii_start();
            // Only a syntactically complete opaque tag can contain commas.
            // On malformed input resume at the next list separator.
            let tag = rest.strip_prefix(b"W/").unwrap_or(rest);
            let quoted = tag.strip_prefix(b"\"").and_then(|inner| {
                let end = inner.iter().position(|b| *b == b'"')?;
                let tail = inner[end + 1..].trim_ascii_start();
                (tail.is_empty() || tail.starts_with(b",")).then_some((&tag[..end + 2], tail))
            });
            if let Some((opaque, tail)) = quoted {
                matched |= opaque == etag.as_bytes();
                rest = tail;
            } else {
                let (entry, tail) =
                    rest.split_at(rest.iter().position(|b| *b == b',').unwrap_or(rest.len()));
                if entry.trim_ascii() == b"*" {
                    return false; // Wildcard is only valid alone.
                }
                rest = tail;
            }
            rest = rest.strip_prefix(b",").unwrap_or(rest);
        }
    }
    matched
}

async fn asset_handler(State(asset): State<&'static Asset>, headers: HeaderMap) -> Response {
    let Some(encoding) = choose(&headers, asset.br.is_some(), asset.gzip.is_some()) else {
        return (
            StatusCode::NOT_ACCEPTABLE,
            [
                (header::VARY, "Accept-Encoding"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            "Not Acceptable\n",
        )
            .into_response();
    };
    let (suffix, meta) = match encoding {
        "br" => (".br", asset.br.as_ref()),
        "gzip" => (".gz", asset.gzip.as_ref()),
        _ => ("", Some(&asset.identity)),
    };
    let (Some(file), Some(meta), Some(mime)) = (
        DIST.get_file(format!("{}{suffix}", asset.path)),
        meta,
        asset.mime(),
    ) else {
        return plain_not_found();
    };
    let etag = format!("\"{}\"", meta.sha256);
    let Ok(tag) = HeaderValue::from_str(&etag) else {
        return plain_not_found();
    };
    let bytes = file.contents();
    if bytes.len() != meta.size {
        return plain_not_found();
    }
    let mut res = if if_none_match_matches(&headers, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let mut res = Response::new(Body::from(bytes));
        res.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
        if encoding != "identity" {
            res.headers_mut()
                .insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
        }
        res
    };
    let cache = if asset.immutable() {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    h.insert(header::ETAG, tag);
    h.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    res
}

static MANIFEST: std::sync::LazyLock<Manifest> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../ui/dist/manifest.json"))
        .expect("verified UI manifest")
});

pub fn assets_router(mode: UiMode) -> Router {
    let mut router = Router::new();
    if mode == UiMode::Enabled {
        for asset in &MANIFEST.files {
            router = router.route(&asset.route(), get(asset_handler).with_state(asset));
        }
    }
    router
}

/// Outermost serve layer: every `/api/*` response (success, error
/// envelope, health, and the SSE stream head) is `no-store`; unknown
/// non-API paths collapse to the small plain 404.
async fn api_headers(
    State(manifest): State<&'static Manifest>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_owned();
    let is_api = path == "/api" || path.starts_with("/api/");
    let mut response = next.run(req).await;
    if is_api {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return response;
    }
    if response.status() == StatusCode::NOT_FOUND {
        response = plain_not_found();
    }
    let h = response.headers_mut();
    if manifest.csp.as_deref() == Some("strict") {
        h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        ));
    }
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

/// Full served build: REST API + durable SSE + embedded assets behind
/// the existing boundary (Host/Origin/bearer/key checks unchanged),
/// with the API `no-store` layer outermost.
pub fn serve_router(config: ServerConfig, state: AppState, sse: SseConfig, ui: UiMode) -> Router {
    let inner = api_router(state.clone())
        .merge(events_router(state, sse))
        .merge(assets_router(ui));
    boundary_router(config, inner).layer(middleware::from_fn_with_state(&*MANIFEST, api_headers))
}

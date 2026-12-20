//! REST routes: transport validation plus exactly one store command per
//! handler, with no policy logic of its own. Phase A covers system,
//! projects, references, and specs (§§3.1-3.4 of the REST contract); later
//! phases append their modules behind the same helpers.
//!
//! Callers compose `boundary_router(config, api_router(state))`; the
//! boundary adds health, host/origin/auth/key checks, and tracing.
use crate::wire::{ApiCode, ApiError, success};
use axum::{
    Router,
    extract::{FromRequest, FromRequestParts, Path},
    http::{HeaderValue, Request, StatusCode, request::Parts},
    response::{IntoResponse, Response as HttpResponse},
    routing::{delete, get, post, put},
};
use deliver_core::types::ActorSource;
use deliver_store::{Audit, Store, StoreError};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use std::sync::Arc;

mod attention;
mod events;
mod export;
mod grants;
mod projects;
mod refs;
mod specs;
mod system;
mod tasks;
mod webhooks;

/// Shared handler state. `Store` is not `Clone`, so it is shared by `Arc`.
#[derive(Clone)]
pub struct AppState {
    pub store: Arc<Store>,
}

/// All API routes for this phase, without health (the boundary adds it).
pub fn api_router(state: AppState) -> Router {
    Router::new()
        .route("/api/v1/doctor", get(system::doctor))
        .route(
            "/api/v1/projects",
            get(projects::list_projects).post(projects::create_project),
        )
        .route("/api/v1/projects/{slug}", get(projects::show_project))
        .route(
            "/api/v1/projects/{slug}/archive",
            post(projects::archive_project),
        )
        .route(
            "/api/v1/projects/{slug}/refs",
            get(refs::list_refs).post(refs::create_ref),
        )
        .route(
            "/api/v1/projects/{slug}/refs/{ref_key}",
            get(refs::show_ref),
        )
        .route(
            "/api/v1/projects/{slug}/specs",
            get(specs::list_specs).post(specs::create_spec),
        )
        .route(
            "/api/v1/projects/{slug}/specs/{spec_key}",
            get(specs::show_spec),
        )
        .route(
            "/api/v1/projects/{slug}/specs/{spec_key}/revisions",
            post(specs::draft_revision),
        )
        .route(
            "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/approve",
            post(specs::approve_revision),
        )
        .route(
            "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/reqs",
            post(specs::upsert_requirement),
        )
        .route(
            "/api/v1/projects/{slug}/specs/{spec_key}/revisions/{rev}/reqs/{req_key}",
            delete(specs::remove_requirement),
        )
        .route(
            "/api/v1/projects/{slug}/reqs/{req_key}/criteria",
            put(specs::set_criteria),
        )
        // Static segments are registered before the `{task_key}` /
        // `{wh_key}` / `{grant_key}` parameter routes so a literal
        // `dispatch` / `outbox` / `flush` / `verify` can never be read
        // as a human key.
        .route(
            "/api/v1/projects/{slug}/tasks",
            get(tasks::list_tasks).post(tasks::plan_tasks),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/dispatch",
            post(tasks::dispatch_tasks),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}",
            get(tasks::show_task),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/ready",
            post(tasks::ready_task),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/claim",
            post(tasks::claim_task),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/artifact",
            post(tasks::submit_artifact),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/ambiguity",
            post(tasks::flag_ambiguity),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/evaluate",
            post(tasks::evaluate_task),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/cancel",
            post(tasks::cancel_task),
        )
        .route(
            "/api/v1/projects/{slug}/tasks/{task_key}/attestations",
            get(tasks::list_attestations).post(tasks::submit_attestation),
        )
        .route(
            "/api/v1/projects/{slug}/attention",
            get(attention::list_attention),
        )
        .route(
            "/api/v1/projects/{slug}/attention/{attention_key}",
            get(attention::show_attention),
        )
        .route(
            "/api/v1/projects/{slug}/attention/{attention_key}/resolve",
            post(attention::resolve_attention),
        )
        .route("/api/v1/projects/{slug}/grants", get(grants::list_grants))
        .route(
            "/api/v1/projects/{slug}/grants/verify",
            post(grants::verify_grants),
        )
        .route(
            "/api/v1/projects/{slug}/grants/{grant_key}",
            get(grants::show_grant),
        )
        .route("/api/v1/projects/{slug}/events", get(events::list_events))
        .route(
            "/api/v1/projects/{slug}/export/markdown",
            get(export::export_markdown),
        )
        .route(
            "/api/v1/projects/{slug}/webhooks",
            get(webhooks::list_webhooks).post(webhooks::register_webhook),
        )
        .route(
            "/api/v1/projects/{slug}/webhooks/outbox",
            get(webhooks::list_outbox),
        )
        .route(
            "/api/v1/projects/{slug}/webhooks/flush",
            post(webhooks::flush_webhooks),
        )
        .route(
            "/api/v1/projects/{slug}/webhooks/{wh_key}",
            delete(webhooks::disable_webhook),
        )
        .with_state(state)
}

pub(crate) fn validation() -> ApiError {
    ApiCode::ValidationError.into()
}

/// JSON-enveloped path parameters. Phase B (and every later phase) MUST
/// use this wrapper instead of axum's `Path` in every handler: axum's
/// `Path` rejection for invalid percent-encoded UTF-8 (or a failed
/// parameter deserialization) is a plain-text 400, which would escape
/// the REST error envelope. This wrapper delegates to `Path<T>` and
/// maps any rejection to the generic validation envelope, echoing
/// neither the rejection text nor the parameter name.
pub(crate) struct JsonPath<T>(pub T);

impl<T, S> FromRequestParts<S> for JsonPath<T>
where
    T: DeserializeOwned + Send,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, ApiError> {
        Path::from_request_parts(parts, state)
            .await
            .map(|Path(value)| Self(value))
            .map_err(|_| validation())
    }
}

/// Confirm flag DTO shared by every confirm-taking route (archive,
/// requirement removal). `null` deserializes as absent; any non-boolean
/// value is a strict-parse validation error via the extractor below.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct ConfirmBody {
    pub(crate) confirm: Option<bool>,
}

/// Confirm-body extractor (`ConfirmJson<ConfirmBody>` or
/// `ConfirmJson<ApproveRevision>`): a zero-length body is treated as
/// `{}` (confirm absent, so the store answers 403 CONFIRM_REQUIRED),
/// while any non-empty body stays fully strict through
/// [`crate::wire::StrictJson`] (JSON content-type, strict parse,
/// `deny_unknown_fields` on the DTO).
pub(crate) struct ConfirmJson<T>(pub T);

impl<T, S> FromRequest<S> for ConfirmJson<T>
where
    T: DeserializeOwned + Send + 'static,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request(req: Request<axum::body::Body>, state: &S) -> Result<Self, ApiError> {
        let (parts, body) = req.into_parts();
        let bytes = axum::body::to_bytes(body, 1024 * 1024)
            .await
            .map_err(|_| validation())?;
        if bytes.is_empty() {
            let value: T =
                serde_json::from_value(serde_json::json!({})).map_err(|_| validation())?;
            return Ok(Self(value));
        }
        let rebuilt = Request::from_parts(parts, axum::body::Body::from(bytes));
        crate::wire::StrictJson::<T>::from_request(rebuilt, state)
            .await
            .map(|crate::wire::StrictJson(value)| Self(value))
    }
}

pub(crate) fn internal() -> ApiError {
    ApiCode::InternalError.into()
}

/// Project slug shape (`^[a-z][a-z0-9-]{0,62}$`), checked before the store
/// so a malformed slug is a 400 rather than a store 404.
pub(crate) fn check_slug(slug: &str) -> Result<(), ApiError> {
    let valid = (1..=63).contains(&slug.len())
        && slug.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if valid { Ok(()) } else { Err(validation()) }
}

/// Canonical human-key shape, delegated to the core key types so the route
/// rule can never drift from the store rule (padded minimum width three,
/// no leading zero beyond that width, positive value).
pub(crate) fn check_key<T>(value: &str) -> Result<(), ApiError>
where
    T: std::str::FromStr,
{
    value.parse::<T>().map_err(|_| validation())?;
    Ok(())
}

fn digits_value(value: &str) -> Result<u64, ApiError> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(validation());
    }
    value.parse::<u64>().map_err(|_| validation())
}

/// A positive revision number from a path segment or `?rev=` value.
pub(crate) fn parse_rev(value: &str) -> Result<i64, ApiError> {
    let n = digits_value(value)?;
    if n == 0 || n > i64::MAX as u64 {
        return Err(validation());
    }
    Ok(n as i64)
}

/// `limit` query value: digits only, range 1-200 (default handled by caller).
pub(crate) fn parse_limit(value: &str) -> Result<u16, ApiError> {
    let n = digits_value(value)?;
    if !(1..=200).contains(&n) {
        return Err(validation());
    }
    Ok(n as u16)
}

/// Audit labels from headers. `X-Deliver-Actor` defaults to `local` and
/// `X-Deliver-Source` to `http`; only cli/mcp/web are accepted as source.
/// Labels only: they are never authorization inputs.
#[derive(Clone)]
pub(crate) struct AuditLabels {
    actor: String,
    source: ActorSource,
    key: Option<String>,
}

impl AuditLabels {
    pub(crate) fn audit(&self) -> Audit<'_> {
        Audit {
            actor: &self.actor,
            source: self.source,
            key: self.key.as_deref(),
        }
    }
}

pub(crate) fn parse_actor(value: Option<&str>) -> String {
    value.map_or_else(|| "local".to_owned(), str::to_owned)
}

pub(crate) fn parse_source(value: Option<&str>) -> Result<ActorSource, ApiError> {
    match value {
        None => Ok(ActorSource::Http),
        Some("cli") => Ok(ActorSource::Cli),
        Some("mcp") => Ok(ActorSource::Mcp),
        Some("web") => Ok(ActorSource::Web),
        Some(_) => Err(validation()),
    }
}

impl<S: Send + Sync> FromRequestParts<S> for AuditLabels {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, ApiError> {
        let headers = &parts.headers;
        let actor = crate::auth::single(headers, "x-deliver-actor")
            .map_err(|_| validation())?
            .map(str::to_owned);
        let source = parse_source(
            crate::auth::single(headers, "x-deliver-source").map_err(|_| validation())?,
        )?;
        let key = crate::auth::single(headers, "idempotency-key")
            .map_err(|_| validation())?
            .map(str::to_owned);
        Ok(Self {
            actor: parse_actor(actor.as_deref()),
            source,
            key,
        })
    }
}

/// Strict query parameters: percent-decoded pairs with duplicate and
/// unknown names rejected by [`QueryParams::opt`] / `ensure_only`, so every
/// rejection uses the JSON error envelope instead of a plain-text 400.
pub(crate) struct QueryParams(Vec<(String, String)>);

impl QueryParams {
    pub(crate) fn ensure_only(&self, allowed: &[&str]) -> Result<(), ApiError> {
        if self
            .0
            .iter()
            .any(|(name, _)| !allowed.contains(&name.as_str()))
        {
            return Err(validation());
        }
        Ok(())
    }

    pub(crate) fn opt(&self, name: &str) -> Result<Option<&str>, ApiError> {
        let mut found: Option<&str> = None;
        for (key, value) in &self.0 {
            if key == name {
                if found.is_some() {
                    return Err(validation());
                }
                found = Some(value);
            }
        }
        Ok(found)
    }

    pub(crate) fn limit(&self) -> Result<Option<u16>, ApiError> {
        match self.opt("limit")? {
            Some(raw) => Ok(Some(parse_limit(raw)?)),
            None => Ok(None),
        }
    }
}

fn decode_component(raw: &str) -> Result<String, ApiError> {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                let hi = bytes.get(i + 1).and_then(|b| hex_value(*b));
                let lo = bytes.get(i + 2).and_then(|b| hex_value(*b));
                let (Some(hi), Some(lo)) = (hi, lo) else {
                    return Err(validation());
                };
                out.push(hi * 16 + lo);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| validation())
}

fn hex_value(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

impl<S: Send + Sync> FromRequestParts<S> for QueryParams {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, ApiError> {
        let raw = parts.uri.query().unwrap_or_default();
        if raw.is_empty() {
            return Ok(Self(Vec::new()));
        }
        let mut pairs = Vec::new();
        for part in raw.split('&') {
            let (name, value) = part.split_once('=').unwrap_or((part, ""));
            pairs.push((decode_component(name)?, decode_component(value)?));
        }
        Ok(Self(pairs))
    }
}

/// Run one blocking store command off the async runtime. A task failure is
/// a generic 500; store errors map through the shared `From<StoreError>`.
pub(crate) async fn blocking<T, F>(work: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, StoreError> + Send + 'static,
{
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(ApiError::from(error)),
        Err(_) => Err(internal()),
    }
}

fn meta_text(meta: &Value, name: &str) -> Result<Option<String>, ApiError> {
    match meta.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(internal()),
    }
}

/// Hoist `next_cursor` (and `project`) out of a store list envelope into
/// the wire envelope, keeping only the collection object as `data`.
pub(crate) fn split_envelope(
    envelope: Value,
) -> Result<(Value, Option<String>, Option<String>), ApiError> {
    let data = envelope.get("data").cloned().ok_or_else(internal)?;
    let meta = envelope.get("meta").ok_or_else(internal)?;
    Ok((
        data,
        meta_text(meta, "project")?,
        meta_text(meta, "next_cursor")?,
    ))
}

pub(crate) fn detail_response(data: Value, project: Option<&str>) -> HttpResponse {
    success(data, project, None).into_response()
}

pub(crate) fn list_response(envelope: Value) -> Result<HttpResponse, ApiError> {
    let (data, project, next_cursor) = split_envelope(envelope)?;
    Ok(success(data, project.as_deref(), next_cursor.as_deref()).into_response())
}

/// A store write response is already a full envelope; surface its status
/// and mark replays with `X-Idempotent-Replay: true`.
pub(crate) fn write_response(response: deliver_store::Response) -> HttpResponse {
    let status = StatusCode::from_u16(response.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let replayed = response.replayed;
    let mut http = (status, axum::Json(response.body)).into_response();
    if replayed {
        http.headers_mut()
            .insert("x-idempotent-replay", HeaderValue::from_static("true"));
    }
    http
}

#[cfg(test)]
mod tests {
    use super::*;
    use deliver_core::types::{RefKey, SpecKey};

    #[test]
    fn slug_shapes() {
        assert!(check_slug("a").is_ok());
        assert!(check_slug("demo-project-1").is_ok());
        assert!(check_slug(&"a".repeat(63)).is_ok());
        assert!(check_slug("").is_err());
        assert!(check_slug("Demo").is_err());
        assert!(check_slug("1demo").is_err());
        assert!(check_slug("-demo").is_err());
        assert!(check_slug("demo_x").is_err());
        assert!(check_slug(&"a".repeat(64)).is_err());
    }

    #[test]
    fn human_key_shapes() {
        assert!(check_key::<RefKey>("REF-001").is_ok());
        assert!(check_key::<RefKey>("REF-999").is_ok());
        assert!(check_key::<RefKey>("REF-1000").is_ok());
        assert!(check_key::<SpecKey>("SPEC-001").is_ok());
        assert!(check_key::<RefKey>("REF-000").is_err());
        assert!(check_key::<RefKey>("REF-01").is_err());
        assert!(check_key::<RefKey>("REF-0001").is_err());
        assert!(check_key::<RefKey>("ref-001").is_err());
        assert!(check_key::<RefKey>("SPEC-001").is_err());
    }

    #[test]
    fn limit_and_rev_parsing() {
        assert!(matches!(parse_limit("1"), Ok(1)));
        assert!(matches!(parse_limit("50"), Ok(50)));
        assert!(matches!(parse_limit("200"), Ok(200)));
        assert!(parse_limit("0").is_err());
        assert!(parse_limit("201").is_err());
        assert!(parse_limit("abc").is_err());
        assert!(parse_limit("").is_err());
        assert!(parse_limit("-1").is_err());
        assert!(parse_limit("+1").is_err());
        assert!(matches!(parse_rev("1"), Ok(1)));
        assert!(matches!(parse_rev("42"), Ok(42)));
        assert!(parse_rev("0").is_err());
        assert!(parse_rev("abc").is_err());
        assert!(parse_rev("").is_err());
    }

    #[test]
    fn audit_label_parsing() {
        assert_eq!(parse_actor(None), "local");
        assert_eq!(parse_actor(Some("alice")), "alice");
        assert!(matches!(parse_source(None), Ok(ActorSource::Http)));
        assert!(matches!(parse_source(Some("cli")), Ok(ActorSource::Cli)));
        assert!(matches!(parse_source(Some("mcp")), Ok(ActorSource::Mcp)));
        assert!(matches!(parse_source(Some("web")), Ok(ActorSource::Web)));
        assert!(parse_source(Some("bogus")).is_err());
        assert!(parse_source(Some("system")).is_err());
        assert!(parse_source(Some("")).is_err());
    }

    #[test]
    fn query_component_decoding() {
        assert!(matches!(decode_component("a+b"), Ok(ref s) if s == "a b"));
        assert!(matches!(decode_component("a%20b"), Ok(ref s) if s == "a b"));
        assert!(matches!(decode_component("%41"), Ok(ref s) if s == "A"));
        assert!(decode_component("%zz").is_err());
        assert!(decode_component("%4").is_err());
        assert!(decode_component("%ff").is_err());
    }
}

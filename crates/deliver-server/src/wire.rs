//! Shared HTTP envelopes and boundary. Release builds abort on panic by
//! design; this boundary maps returned errors only and does not catch panics.
use crate::auth::{self, ServerConfig};
use axum::{
    Json, Router,
    body::to_bytes,
    extract::{DefaultBodyLimit, FromRequest, MatchedPath, Request},
    http::{HeaderName, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use deliver_core::canonical::parse_strict;
use deliver_store::StoreError;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::time::Instant;
use tower_http::sensitive_headers::SetSensitiveRequestHeadersLayer;
use tracing_subscriber::prelude::*;

const LIMIT: usize = 1024 * 1024;
pub(crate) const TASK_FILE: &str = "/api/v1/projects/{slug}/tasks/{task_key}/file";
const TARGET: &str = "deliver_server::request";

pub fn success(data: Value, project: Option<&str>, next_cursor: Option<&str>) -> Json<Value> {
    Json(json!({"ok":true,"data":data,"meta":{"project":project,"next_cursor":next_cursor}}))
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ApiCode {
    ValidationError,
    Unauthorized,
    ConfirmRequired,
    NotFound,
    TakenByOther,
    TimeIsUp,
    AnswerNotAllowed,
    Conflict,
    InvalidTransition,
    ArtifactHashMismatch,
    IdempotencyConflict,
    SpecNotApproved,
    DependencyUnmet,
    InternalError,
}

#[derive(Clone, Debug)]
pub struct ApiError {
    code: ApiCode,
    status: StatusCode,
    message: &'static str,
    /// Optional machine-readable `error.details` object. Set only where
    /// the REST contract names one (grant verification and artifact copies);
    /// all other errors keep the fixed generic message and no details.
    details: Option<Value>,
}

impl ApiError {
    pub(crate) fn forbidden() -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            ..ApiCode::Unauthorized.into()
        }
    }

    /// Attach a `details` object to an error built from an `ApiCode`
    /// (currently only the grants-verify 409 CONFLICT carrying the
    /// first broken `grant_key`).
    pub(crate) fn with_details(code: ApiCode, details: Value) -> Self {
        Self {
            details: Some(details),
            ..code.into()
        }
    }
}

impl From<ApiCode> for ApiError {
    fn from(code: ApiCode) -> Self {
        use ApiCode::*;
        let (status, message) = match code {
            ValidationError => (StatusCode::BAD_REQUEST, "Invalid request"),
            Unauthorized => (StatusCode::UNAUTHORIZED, "Unauthorized"),
            ConfirmRequired => (StatusCode::FORBIDDEN, "Confirmation required"),
            NotFound => (StatusCode::NOT_FOUND, "Not found"),
            TakenByOther => (StatusCode::CONFLICT, "This take does not belong to you"),
            TimeIsUp => (StatusCode::CONFLICT, "The time for this step ran out"),
            AnswerNotAllowed => (StatusCode::CONFLICT, "The step does not allow this answer"),
            Conflict => (StatusCode::CONFLICT, "Conflict"),
            InvalidTransition => (StatusCode::CONFLICT, "Invalid transition"),
            ArtifactHashMismatch => (StatusCode::CONFLICT, "Artifact hash mismatch"),
            IdempotencyConflict => (StatusCode::CONFLICT, "Idempotency conflict"),
            SpecNotApproved => (StatusCode::UNPROCESSABLE_ENTITY, "Spec not approved"),
            DependencyUnmet => (StatusCode::UNPROCESSABLE_ENTITY, "Dependency unmet"),
            InternalError => (StatusCode::INTERNAL_SERVER_ERROR, "Internal server error"),
        };
        Self {
            code,
            status,
            message,
            details: None,
        }
    }
}

/// Archived projects conflict with writes (409). Busy and infrastructure
/// failures return a generic 500, never the underlying diagnostic.
impl From<StoreError> for ApiError {
    fn from(error: StoreError) -> Self {
        use StoreError::*;
        match error {
            InvalidFlags => {
                return Self::with_details(ApiCode::ValidationError, json!({"field":"flags"}));
            }
            InvalidCopy => {
                return Self::with_details(
                    ApiCode::ValidationError,
                    json!({"field":"artifact_text","limit_bytes":262144}),
                );
            }
            InvalidFlow(error) => {
                return Self::with_details(ApiCode::ValidationError, flow_details(&error));
            }
            CopyMismatch {
                field,
                expected,
                received,
            } => {
                return Self::with_details(
                    ApiCode::ArtifactHashMismatch,
                    json!({"field":field,"expected":expected,"received":received}),
                );
            }
            Validation => ApiCode::ValidationError,
            ConfirmRequired => ApiCode::ConfirmRequired,
            NotFound => ApiCode::NotFound,
            TakenByOther => ApiCode::TakenByOther,
            TimeIsUp => ApiCode::TimeIsUp,
            AnswerNotAllowed => ApiCode::AnswerNotAllowed,
            Conflict | Archived => ApiCode::Conflict,
            InvalidTransition => ApiCode::InvalidTransition,
            ArtifactHashMismatch => ApiCode::ArtifactHashMismatch,
            IdempotencyConflict => ApiCode::IdempotencyConflict,
            SpecNotApproved => ApiCode::SpecNotApproved,
            DependencyUnmet => ApiCode::DependencyUnmet,
            Busy
            | LockPoisoned
            | Sqlite(_)
            | InvalidData
            | ReaderRequiresPath
            | ChecksumMismatch { .. }
            | NewerVersion { .. }
            | DatabasePath(_)
            | UnsupportedSqlite(_) => ApiCode::InternalError,
        }
        .into()
    }
}

/// Why a flow was refused. Both parts are safe to repeat: the reason comes
/// from a closed list and the name has passed the name rule.
pub fn flow_details(error: &deliver_core::flow::FlowError) -> Value {
    let mut details = json!({"field":"flow","reason":error.reason.code()});
    if let Some(at) = &error.at {
        details["at"] = json!(at);
    }
    details
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut error = json!({"code":self.code,"message":self.message});
        if let Some(details) = self.details {
            error["details"] = details;
        }
        (self.status, Json(json!({"ok":false,"error":error}))).into_response()
    }
}

/// Request DTOs (including nested structs) must use serde deny_unknown_fields.
pub struct StrictJson<T>(pub T);

pub(crate) fn json_type(value: &str) -> bool {
    let mut parts = value.split(';').map(str::trim);
    if !parts
        .next()
        .is_some_and(|v| v.eq_ignore_ascii_case("application/json"))
    {
        return false;
    }
    match parts.next() {
        None => true,
        Some(param) => {
            parts.next().is_none()
                && param.split_once('=').is_some_and(|(k, v)| {
                    k.trim().eq_ignore_ascii_case("charset")
                        && v.trim().eq_ignore_ascii_case("utf-8")
                })
        }
    }
}

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for StrictJson<T> {
    type Rejection = ApiError;
    async fn from_request(req: Request, _: &S) -> Result<Self, ApiError> {
        let invalid = ApiCode::ValidationError;
        if !auth::single(req.headers(), "content-type")
            .map_err(|_| invalid)?
            .is_some_and(json_type)
        {
            return Err(invalid.into());
        }
        let bytes = to_bytes(req.into_body(), LIMIT)
            .await
            .map_err(|_| invalid)?;
        let value = parse_strict(&bytes).map_err(|_| invalid)?;
        serde_json::from_value(value)
            .map(Self)
            .map_err(|_| invalid.into())
    }
}

/// Install only the boundary's request events, never dependency diagnostics.
pub fn install_stderr() -> Result<(), tracing_subscriber::util::TryInitError> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(std::io::stderr)
                .without_time()
                .with_target(false)
                .with_level(false)
                .with_ansi(false)
                .with_filter(tracing_subscriber::filter::filter_fn(|meta| {
                    meta.target() == TARGET && meta.is_event()
                })),
        )
        .try_init()
}

// Outside auth and extractors so even early rejections get the file policy.
async fn file_headers(route: Option<MatchedPath>, mut response: Response) -> Response {
    if route.as_ref().map(MatchedPath::as_str) == Some(TASK_FILE) {
        let headers = response.headers_mut();
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            header::HeaderValue::from_static("nosniff"),
        );
        headers.insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
    }
    response
}

async fn trace(req: Request, next: Next) -> Response {
    let start = Instant::now();
    // Extension methods are arbitrary caller-controlled strings.
    let method = match req.method().as_str() {
        "GET" => "GET",
        "POST" => "POST",
        "PUT" => "PUT",
        "DELETE" => "DELETE",
        "PATCH" => "PATCH",
        "HEAD" => "HEAD",
        "OPTIONS" => "OPTIONS",
        "TRACE" => "TRACE",
        "CONNECT" => "CONNECT",
        _ => "OTHER",
    };
    let route = req.extensions().get::<MatchedPath>().cloned();
    let response = next.run(req).await;
    tracing::info!(
        target: TARGET,
        method,
        route = route.as_ref().map_or("unmatched", MatchedPath::as_str),
        status = response.status().as_u16(),
        latency_us = start.elapsed().as_micros() as u64,
    );
    response
}

/// HEAD is not a listed method on any route, but axum's `get` would
/// implicitly serve it. Reject it with the 404 NOT_FOUND envelope.
/// Installed inside the auth guard, so an unauthenticated HEAD still
/// gets the guard's 401/403 and never becomes an oracle.
async fn reject_head(req: Request, next: Next) -> Response {
    if req.method() == Method::HEAD {
        return ApiError::from(ApiCode::NotFound).into_response();
    }
    next.run(req).await
}

/// Supply application routes without fallbacks or a health route.
/// Sensitive headers and template-only tracing wrap Host → Origin → bearer
/// → key validation → handler (including any store lookup or replay).
/// The wire contract has no 405, so unknown paths and wrong methods both
/// return the same 404 NOT_FOUND envelope. No CORS or preflight layer.
pub fn boundary_router(config: ServerConfig, inner: Router) -> Router {
    let missing = || async { ApiError::from(ApiCode::NotFound) };
    inner
        .route(
            auth::HEALTH,
            get(|| async { success(json!({"ok":true}), None, None) }),
        )
        .fallback(missing)
        .method_not_allowed_fallback(missing)
        .layer(DefaultBodyLimit::max(LIMIT))
        .layer(middleware::from_fn(auth::validate_key))
        .layer(middleware::from_fn(reject_head))
        .layer(middleware::from_fn_with_state(
            std::sync::Arc::new(config),
            auth::guard,
        ))
        .layer(middleware::map_response(file_headers))
        .layer(middleware::from_fn(trace))
        .layer(SetSensitiveRequestHeadersLayer::new([
            header::AUTHORIZATION,
            header::COOKIE,
            header::PROXY_AUTHORIZATION,
            HeaderName::from_static("idempotency-key"),
        ]))
}

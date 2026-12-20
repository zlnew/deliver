//! §3.8 Markdown export. Success is `text/markdown` (not the JSON
//! envelope, per REST §2); errors keep the JSON error envelope via
//! `blocking`'s `From<StoreError>`.
use super::{AppState, JsonPath, QueryParams, blocking, check_key, check_slug};
use crate::wire::ApiError;
use axum::{
    extract::State,
    http::{HeaderValue, header},
    response::{IntoResponse, Response as HttpResponse},
};
use deliver_core::types::SpecKey;

pub(crate) async fn export_markdown(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["spec_key"])?;
    check_slug(&slug)?;
    let spec_key = query.opt("spec_key")?.map(str::to_owned);
    if let Some(spec) = &spec_key {
        check_key::<SpecKey>(spec)?;
    }
    let store = state.store.clone();
    let text = blocking(move || store.export_markdown(&slug, spec_key.as_deref())).await?;
    let mut response = text.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/markdown; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

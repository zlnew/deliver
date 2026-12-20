//! §3.3 references.
use super::{
    AppState, AuditLabels, JsonPath, QueryParams, blocking, check_key, check_slug, detail_response,
    list_response, write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response as HttpResponse};
use deliver_core::types::RefKey;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CreateRef {
    title: String,
    version: String,
    uri: Option<String>,
    sha256: String,
    text_excerpt: Option<String>,
}

pub(crate) async fn list_refs(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["q", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?.unwrap_or(50);
    let search = query.opt("q")?.map(str::to_owned);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope =
        blocking(move || store.list_refs(&slug, search.as_deref(), limit, cursor.as_deref()))
            .await?;
    list_response(envelope)
}

pub(crate) async fn create_ref(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<CreateRef>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let store = state.store.clone();
    let response = blocking(move || {
        store.add_ref(
            labels.audit(),
            &slug,
            &input.title,
            &input.version,
            input.uri.as_deref(),
            &input.sha256,
            input.text_excerpt.as_deref(),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn show_ref(
    State(state): State<AppState>,
    JsonPath((slug, ref_key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<RefKey>(&ref_key)?;
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_ref(&slug, &ref_key)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

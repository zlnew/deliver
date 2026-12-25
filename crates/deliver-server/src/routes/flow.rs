//! The steps of a project.
use super::{
    AppState, AuditLabels, JsonPath, QueryParams, blocking, check_slug, detail_response, parse_rev,
    write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response as HttpResponse};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SetFlow {
    flow: Value,
}

pub(crate) async fn show_flow(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["version"])?;
    check_slug(&slug)?;
    let version = query.opt("version")?.map(parse_rev).transpose()?;
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_flow(&slug, version)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

pub(crate) async fn set_flow(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<SetFlow>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let store = state.store.clone();
    let response = blocking(move || store.set_flow(labels.audit(), &slug, &input.flow)).await?;
    Ok(write_response(response))
}

//! §3.2 projects.
use super::{
    AppState, AuditLabels, QueryParams, blocking, check_slug, detail_response, list_response,
    write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{
    extract::{Path, State},
    response::Response as HttpResponse,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CreateProject {
    slug: String,
    name: String,
    description: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ConfirmBody {
    confirm: Option<bool>,
}

pub(crate) async fn list_projects(
    State(state): State<AppState>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["limit", "cursor"])?;
    let limit = query.limit()?.unwrap_or(50);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope = blocking(move || store.list_projects(None, limit, cursor.as_deref())).await?;
    list_response(envelope)
}

pub(crate) async fn create_project(
    State(state): State<AppState>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<CreateProject>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&input.slug)?;
    let store = state.store.clone();
    let response = blocking(move || {
        store.create_project(
            labels.audit(),
            &input.slug,
            &input.name,
            input.description.as_deref(),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn show_project(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_project(&slug)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

pub(crate) async fn archive_project(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<ConfirmBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let confirm = input.confirm.unwrap_or(false);
    let store = state.store.clone();
    let response = blocking(move || store.archive_project(labels.audit(), &slug, confirm)).await?;
    Ok(write_response(response))
}

use super::{
    AppState, ConfirmJson, JsonPath, ListenerAction, QueryParams, blocking, check_slug,
    detail_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response};

pub(super) async fn list(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<Response, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let project = slug.clone();
    let data = blocking(move || state.store.listeners(&slug)).await?;
    Ok(detail_response(data, Some(&project)))
}

pub(super) async fn session(
    State(state): State<AppState>,
    JsonPath((slug, name)): JsonPath<(String, String)>,
    query: QueryParams,
    StrictJson(action): StrictJson<ListenerAction>,
) -> Result<Response, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let project = slug.clone();
    let data = blocking(move || state.store.listen(&slug, &name, &action)).await?;
    Ok(detail_response(data, Some(&project)))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Empty {}

pub(super) async fn again(
    State(state): State<AppState>,
    JsonPath((slug, name)): JsonPath<(String, String)>,
    query: QueryParams,
    _: ConfirmJson<Empty>,
) -> Result<Response, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let project = slug.clone();
    let data = blocking(move || state.store.again(&slug, &name)).await?;
    Ok(detail_response(data, Some(&project)))
}

pub(super) async fn forget(
    State(state): State<AppState>,
    JsonPath((slug, name)): JsonPath<(String, String)>,
    query: QueryParams,
    _: ConfirmJson<Empty>,
) -> Result<Response, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let project = slug.clone();
    let data = blocking(move || state.store.forget_listener(&slug, &name)).await?;
    Ok(detail_response(data, Some(&project)))
}

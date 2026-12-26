//! §3.8 delivery grants.
use super::{
    AppState, ConfirmJson, JsonPath, QueryParams, blocking, check_key, check_slug, detail_response,
    list_response, validation,
};
use crate::wire::{ApiCode, ApiError};
use axum::{extract::State, response::Response as HttpResponse};
use novalit_core::types::{GrtKey, TaskKey};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct VerifyBody {
    grant_key: Option<String>,
}

pub(crate) async fn list_grants(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["task_key", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?;
    let task_key = query.opt("task_key")?.map(str::to_owned);
    if let Some(task) = &task_key {
        check_key::<TaskKey>(task)?;
    }
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope =
        blocking(move || store.list_grants(&slug, task_key.as_deref(), limit, cursor.as_deref()))
            .await?;
    list_response(envelope)
}

pub(crate) async fn show_grant(
    State(state): State<AppState>,
    JsonPath((slug, grant_key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<GrtKey>(&grant_key)?;
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_grant(&slug, &grant_key)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

pub(crate) async fn verify_grants(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<VerifyBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    if let Some(key) = &input.grant_key {
        check_key::<GrtKey>(key).map_err(|_| validation())?;
    }
    let store = state.store.clone();
    let grant_key = input.grant_key.clone();
    let verify_slug = slug.clone();
    let result = blocking(move || store.verify_grants(&verify_slug, grant_key.as_deref())).await?;
    match result {
        Ok(verified) => Ok(detail_response(json!({"verified": verified}), Some(&slug))),
        Err(broken) => Err(ApiError::with_details(
            ApiCode::Conflict,
            json!({"grant_key": broken}),
        )),
    }
}

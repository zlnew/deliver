//! §3.9 webhooks. Responses are the store's hook projection, which
//! exposes only the `secret_ref` name (`env:VAR`), never a resolved
//! secret value.
use super::{
    AppState, AuditLabels, ConfirmBody, ConfirmJson, JsonPath, QueryParams, blocking, check_array,
    check_key, check_slug, list_response, write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response as HttpResponse};
use novalit_core::types::WhKey;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RegisterWebhook {
    url: String,
    events: Vec<String>,
    secret_ref: String,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct FlushBody {
    retry_dead: Option<bool>,
}

pub(crate) async fn list_webhooks(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?.unwrap_or(50);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope = blocking(move || store.list_webhooks(&slug, limit, cursor.as_deref())).await?;
    list_response(envelope)
}

pub(crate) async fn register_webhook(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<RegisterWebhook>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_array(&input.events)?;
    let store = state.store.clone();
    let response = blocking(move || {
        let events: Vec<&str> = input.events.iter().map(String::as_str).collect();
        store.add_webhook(
            labels.audit(),
            &slug,
            &input.url,
            &events,
            &input.secret_ref,
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn disable_webhook(
    State(state): State<AppState>,
    JsonPath((slug, wh_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<ConfirmBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<WhKey>(&wh_key)?;
    let confirm = input.confirm.unwrap_or(false);
    let store = state.store.clone();
    let response =
        blocking(move || store.remove_webhook(labels.audit(), &slug, &wh_key, confirm)).await?;
    Ok(write_response(response))
}

pub(crate) async fn list_outbox(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["status", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?.unwrap_or(50);
    let status = query.opt("status")?.map(str::to_owned);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope =
        blocking(move || store.list_outbox(&slug, status.as_deref(), limit, cursor.as_deref()))
            .await?;
    list_response(envelope)
}

pub(crate) async fn flush_webhooks(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<FlushBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let retry_dead = input.retry_dead.unwrap_or(false);
    let store = state.store.clone();
    let response =
        blocking(move || store.flush_webhooks(labels.audit(), &slug, retry_dead)).await?;
    if let Some(signal) = state.webhook_signal {
        signal.notify_one();
    }
    Ok(write_response(response))
}

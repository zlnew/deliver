//! §3.7 attention queue.
use super::{
    AppState, AuditLabels, ConfirmJson, JsonPath, QueryParams, blocking, check_key,
    check_opt_array, check_slug, detail_response, list_response, validation, write_response,
};
use crate::wire::{ApiCode, ApiError};
use axum::{extract::State, response::Response as HttpResponse};
use deliver_core::types::{AcKey, AtnKey, AttentionDecision};
use deliver_store::ResolveRequest;
use serde::Deserialize;
use std::str::FromStr;

// Kept separate for the wire name `override`.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct ResolveWire {
    decision: Option<String>,
    #[serde(rename = "override")]
    override_value: Option<bool>,
    comment: Option<String>,
    to_rev: Option<i64>,
    ac_keys: Option<Vec<String>>,
    confirm: Option<bool>,
}

pub(crate) async fn list_attention(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["status", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?;
    let status = query.opt("status")?.map(str::to_owned);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope =
        blocking(move || store.list_attention(&slug, status.as_deref(), limit, cursor.as_deref()))
            .await?;
    list_response(envelope)
}

pub(crate) async fn show_attention(
    State(state): State<AppState>,
    JsonPath((slug, attention_key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<AtnKey>(&attention_key)?;
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_attention(&slug, &attention_key)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

pub(crate) async fn resolve_attention(
    State(state): State<AppState>,
    JsonPath((slug, attention_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<ResolveWire>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<AtnKey>(&attention_key)?;
    let confirm = input.confirm.unwrap_or(false);
    // Confirm is rejected before schema validation of the remaining
    // fields (MCP §4 / REST §3.10), exactly as the store checks it first
    // in `resolve_attention`. Strict field shapes (unknown/wrong-typed
    // fields) have already been rejected by the DTO extractor above.
    if !confirm {
        return Err(ApiCode::ConfirmRequired.into());
    }
    let decision_raw = input.decision.ok_or_else(validation)?;
    let decision = AttentionDecision::from_str(&decision_raw).map_err(|_| validation())?;
    check_opt_array(&input.ac_keys)?;
    if let Some(keys) = &input.ac_keys {
        for key in keys {
            check_key::<AcKey>(key)?;
        }
    }
    let store = state.store.clone();
    let comment = input.comment.clone();
    let ac_owned = input.ac_keys.clone();
    let response = blocking(move || {
        let ac_refs: Option<Vec<&str>> = ac_owned
            .as_ref()
            .map(|keys| keys.iter().map(String::as_str).collect());
        let req = ResolveRequest {
            decision,
            confirm,
            override_flag: input.override_value,
            comment: comment.as_deref(),
            to_rev: input.to_rev,
            ac_keys: ac_refs.as_deref(),
        };
        store.resolve_attention(labels.audit(), &slug, &attention_key, req)
    })
    .await?;
    Ok(write_response(response))
}

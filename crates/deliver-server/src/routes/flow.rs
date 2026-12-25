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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NextBody {
    can: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BeatBody {
    take: String,
    says: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DoneBody {
    take: String,
    answer: String,
    note: Option<String>,
    artifact: Option<StepArtifact>,
    #[serde(default, deserialize_with = "present")]
    flags: Option<Value>,
}
// Keep explicit null distinct from omission for the store's field error.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct StepArtifact {
    artifact_uri: String,
    artifact_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    artifact_text: Option<String>,
}

pub(crate) async fn next(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    super::ConfirmJson(input): super::ConfirmJson<NextBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let store = state.store.clone();
    let response = blocking(move || {
        store.next(
            labels.audit(),
            &slug,
            &input
                .can
                .as_deref()
                .unwrap_or_default()
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn beat(
    State(state): State<AppState>,
    JsonPath((slug, key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<BeatBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    super::check_key::<deliver_core::types::TaskKey>(&key)?;
    let store = state.store.clone();
    let response = blocking(move || {
        store.beat(
            labels.audit(),
            &slug,
            &key,
            &input.take,
            input.says.as_deref(),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn done(
    State(state): State<AppState>,
    JsonPath((slug, key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<DoneBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    super::check_key::<deliver_core::types::TaskKey>(&key)?;
    let mut body = serde_json::json!({"take":input.take,"answer":input.answer});
    if let Some(note) = input.note {
        body["note"] = Value::String(note);
    }
    if let Some(flags) = input.flags {
        body["flags"] = flags;
    }
    if let Some(a) = input.artifact {
        body["artifact"] = serde_json::json!(a);
    }
    let store = state.store.clone();
    let response = blocking(move || store.done(labels.audit(), &slug, &key, &body)).await?;
    Ok(write_response(response))
}

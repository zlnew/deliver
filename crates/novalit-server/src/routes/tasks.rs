//! §3.5 tasks and §3.6 attestations. Transport validation
//! only: each handler calls exactly one store command.
use super::{
    AppState, AuditLabels, ConfirmJson, JsonPath, QueryParams, blocking, check_array, check_key,
    check_slug, detail_response, list_response, validation, write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response as HttpResponse};
use novalit_core::types::{AcKey, SpecKey, TaskKey};
use novalit_store::Response;
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct TaskItem {
    title: String,
    description: Option<String>,
    ac_keys: Vec<String>,
    target_uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PlanTasks {
    spec_key: String,
    rev: i64,
    tasks: Vec<TaskItem>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ArtifactBody {
    artifact_uri: String,
    artifact_text: Option<String>,
    artifact_hash: String,
    summary: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct CancelBody {
    reason: Option<String>,
    confirm: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AttestBody {
    ac_key: String,
    artifact_hash: String,
    status: String,
    summary: Option<String>,
    evidence_uri: Option<String>,
    light: Option<Value>,
    attestor: Option<String>,
}

fn task_item_value(item: &TaskItem) -> Value {
    let mut object = Map::new();
    object.insert("title".to_owned(), json!(item.title));
    if let Some(description) = &item.description {
        object.insert("description".to_owned(), json!(description));
    }
    object.insert("ac_keys".to_owned(), json!(item.ac_keys));
    if let Some(target) = &item.target_uri {
        object.insert("target_uri".to_owned(), json!(target));
    }
    Value::Object(object)
}

fn shape_attest(mut response: Response) -> Response {
    if let Some(data) = response.body.get("data").cloned() {
        let mut shaped = Map::new();
        for name in ["att_key", "task_state", "grant_key", "attention_key"] {
            if let Some(value) = data.get(name) {
                shaped.insert(name.to_owned(), value.clone());
            }
        }
        response.body["data"] = Value::Object(shaped);
    }
    response
}

pub(crate) async fn list_tasks(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["state", "spec_key", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?;
    let state_filter = query.opt("state")?.map(str::to_owned);
    let spec_key = query.opt("spec_key")?.map(str::to_owned);
    if let Some(spec) = &spec_key {
        check_key::<SpecKey>(spec)?;
    }
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope = blocking(move || {
        store.list_tasks(
            &slug,
            state_filter.as_deref(),
            spec_key.as_deref(),
            limit,
            cursor.as_deref(),
        )
    })
    .await?;
    list_response(envelope)
}

pub(crate) async fn plan_tasks(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<PlanTasks>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&input.spec_key)?;
    check_array(&input.tasks)?;
    for item in &input.tasks {
        check_array(&item.ac_keys)?;
        for ac in &item.ac_keys {
            check_key::<AcKey>(ac)?;
        }
    }
    let tasks: Vec<Value> = input.tasks.iter().map(task_item_value).collect();
    let store = state.store.clone();
    let response = blocking(move || {
        store.plan_tasks(labels.audit(), &slug, &input.spec_key, input.rev, &tasks)
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn task_file(
    State(state): State<AppState>,
    JsonPath((slug, key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["artifact_hash"])?;
    let expected = query.opt("artifact_hash")?.map(str::to_owned);
    let (bound, bytes) =
        blocking(move || state.store.task_file(&slug, &key, expected.as_deref())).await?;
    let digest = novalit_core::canonical::sha256_hex(&bytes);
    HttpResponse::builder()
        .header("content-type", "text/plain; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store")
        .header("x-novalit-artifact-hash", bound)
        .header("x-novalit-content-hash", digest.to_string())
        .body(bytes.into())
        .map_err(|_| super::internal())
}

pub(crate) async fn show_task(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_task(&slug, &task_key)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

pub(crate) async fn submit_artifact(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<ArtifactBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let mut body = Map::new();
    body.insert("artifact_uri".to_owned(), json!(input.artifact_uri));
    body.insert("artifact_hash".to_owned(), json!(input.artifact_hash));
    if let Some(text) = input.artifact_text {
        body.insert("artifact_text".into(), Value::String(text));
    }
    if let Some(summary) = &input.summary {
        body.insert("summary".to_owned(), json!(summary));
    }
    let value = Value::Object(body);
    let store = state.store.clone();
    let response =
        blocking(move || store.submit_artifact(labels.audit(), &slug, &task_key, &value)).await?;
    Ok(write_response(response))
}

pub(crate) async fn cancel_task(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<CancelBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let confirm = input.confirm.unwrap_or(false);
    let reason = input.reason.clone().unwrap_or_default();
    let store = state.store.clone();
    let response =
        blocking(move || store.cancel_task(labels.audit(), &slug, &task_key, &reason, confirm))
            .await?;
    Ok(write_response(response))
}

pub(crate) async fn list_attestations(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["include_voided", "limit", "cursor"])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let limit = query.limit()?;
    let include_voided = match query.opt("include_voided")? {
        None | Some("false") => false,
        Some("true") => true,
        Some(_) => return Err(validation()),
    };
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope = blocking(move || {
        store.list_attestations(&slug, &task_key, include_voided, limit, cursor.as_deref())
    })
    .await?;
    list_response(envelope)
}

pub(crate) async fn submit_attestation(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<AttestBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    check_key::<AcKey>(&input.ac_key)?;
    let mut body = Map::new();
    body.insert("ac_key".to_owned(), json!(input.ac_key));
    body.insert("artifact_hash".to_owned(), json!(input.artifact_hash));
    body.insert("status".to_owned(), json!(input.status));
    if let Some(summary) = &input.summary {
        body.insert("summary".to_owned(), json!(summary));
    }
    if let Some(light) = input.light {
        body.insert("light".into(), light);
    }
    if let Some(uri) = &input.evidence_uri {
        body.insert("evidence_uri".to_owned(), json!(uri));
    }
    if let Some(attestor) = &input.attestor {
        body.insert("attestor".to_owned(), json!(attestor));
    }
    let value = Value::Object(body);
    let store = state.store.clone();
    let response = blocking(move || store.attest(labels.audit(), &slug, &task_key, &value)).await?;
    Ok(write_response(shape_attest(response)))
}
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct AcceptBody {
    comment: Option<String>,
    confirm: Option<bool>,
}

pub(crate) async fn accept_task(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<AcceptBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let confirm = input.confirm.unwrap_or(false);
    let comment = input.comment.clone().unwrap_or_default();
    let store = state.store.clone();
    let response =
        blocking(move || store.accept_task(labels.audit(), &slug, &task_key, &comment, confirm))
            .await?;
    Ok(write_response(response))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AskBody {
    question: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AnswerBody {
    answer: Option<String>,
    confirm: Option<bool>,
}

pub(crate) async fn ask_task(
    State(state): State<AppState>,
    JsonPath((slug, key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<AskBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let response = blocking(move || {
        state
            .store
            .ask_task(labels.audit(), &slug, &key, &input.question)
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn answer_task(
    State(state): State<AppState>,
    JsonPath((slug, key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<AnswerBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let response = blocking(move || {
        state.store.answer_task(
            labels.audit(),
            &slug,
            &key,
            input.answer.as_deref().unwrap_or_default(),
            input.confirm.unwrap_or(false),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn light(
    State(state): State<AppState>,
    JsonPath((slug, key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let light = blocking(move || state.store.light(&slug, &key)).await?;
    HttpResponse::builder()
        .header("content-type", light.mime())
        .header("x-content-type-options", "nosniff")
        .header("content-disposition", "attachment")
        .header("cache-control", "private")
        .body(light.bytes.into())
        .map_err(|_| super::internal())
}

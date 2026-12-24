//! §3.5 tasks & dispatch and §3.6 attestations. Transport validation
//! only: each handler calls exactly one store command.
use super::{
    AppState, AuditLabels, ConfirmJson, JsonPath, QueryParams, blocking, check_array, check_key,
    check_opt_array, check_slug, detail_response, list_response, validation, write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response as HttpResponse};
use deliver_core::types::{AcKey, SpecKey, TaskKey};
use deliver_store::Response;
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct EmptyBody {}

#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct TaskItem {
    title: String,
    description: Option<String>,
    risk: String,
    ac_keys: Vec<String>,
    target_uri: Option<String>,
    depends_on: Option<Vec<String>>,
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
pub(crate) struct DispatchBody {
    task_keys: Vec<String>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct ClaimBody {
    agent_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ArtifactBody {
    artifact_uri: String,
    artifact_text: Option<String>,
    artifact_hash: String,
    ambiguity: Option<bool>,
    summary: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AmbiguityBody {
    reason: String,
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
    score: Option<f64>,
    summary: Option<String>,
    evidence_uri: Option<String>,
    attestor: Option<String>,
}

fn task_item_value(item: &TaskItem) -> Value {
    let mut object = Map::new();
    object.insert("title".to_owned(), json!(item.title));
    if let Some(description) = &item.description {
        object.insert("description".to_owned(), json!(description));
    }
    object.insert("risk".to_owned(), json!(item.risk));
    object.insert("ac_keys".to_owned(), json!(item.ac_keys));
    if let Some(target) = &item.target_uri {
        object.insert("target_uri".to_owned(), json!(target));
    }
    if let Some(deps) = &input_deps(item) {
        object.insert("depends_on".to_owned(), json!(deps));
    }
    Value::Object(object)
}

fn input_deps(item: &TaskItem) -> Option<Vec<String>> {
    item.depends_on.clone()
}

/// Attest submit HTTP shape is the MCP `attest_submit` output
/// (`{att_key, task_state, missing_gates[], grant_key?, attention_key?}`):
/// the store envelope also carries `decision`/`reasons`, which belong to
/// the evaluate output only, so they are dropped here. Applied to replayed
/// responses too, so a replay body is byte-identical to the first.
fn shape_attest(mut response: Response) -> Response {
    if let Some(data) = response.body.get("data").cloned() {
        let mut shaped = Map::new();
        for name in [
            "att_key",
            "task_state",
            "missing_gates",
            "grant_key",
            "attention_key",
        ] {
            if let Some(value) = data.get(name) {
                shaped.insert(name.to_owned(), value.clone());
            }
        }
        if !shaped.contains_key("missing_gates") {
            shaped.insert("missing_gates".to_owned(), json!([]));
        }
        response.body["data"] = Value::Object(shaped);
    }
    response
}

/// Evaluate HTTP shape is the MCP `task_evaluate` output
/// (`{task_state, decision, reasons[], next_gate?}`) where `decision` is
/// the resulting state (MCP §4). The store's triage `decision`
/// (WAITING/AUTO/NEEDS_ATTENTION) and its `missing_gates`/`grant_key`/
/// `attention_key` fields are not part of that shape and are dropped.
fn shape_evaluate(mut response: Response) -> Response {
    if let Some(data) = response.body.get("data").cloned() {
        let mut shaped = Map::new();
        shaped.insert(
            "task_state".to_owned(),
            data.get("task_state").cloned().unwrap_or(Value::Null),
        );
        shaped.insert(
            "decision".to_owned(),
            data.get("task_state").cloned().unwrap_or(Value::Null),
        );
        shaped.insert(
            "reasons".to_owned(),
            data.get("reasons").cloned().unwrap_or(json!([])),
        );
        if let Some(next_gate) = data.get("next_gate") {
            shaped.insert("next_gate".to_owned(), next_gate.clone());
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
    query.ensure_only(&["state", "risk", "spec_key", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?;
    let state_filter = query.opt("state")?.map(str::to_owned);
    let risk = query.opt("risk")?.map(str::to_owned);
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
            risk.as_deref(),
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
        check_opt_array(&item.depends_on)?;
        if let Some(deps) = &item.depends_on {
            for dep in deps {
                check_key::<TaskKey>(dep)?;
            }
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
    let digest = deliver_core::canonical::sha256_hex(&bytes);
    HttpResponse::builder()
        .header("content-type", "text/plain; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store")
        .header("x-deliver-artifact-hash", bound)
        .header("x-deliver-content-hash", digest.to_string())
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

pub(crate) async fn ready_task(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(_input): ConfirmJson<EmptyBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let store = state.store.clone();
    let response = blocking(move || store.ready_task(labels.audit(), &slug, &task_key)).await?;
    Ok(write_response(response))
}

pub(crate) async fn dispatch_tasks(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<DispatchBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_array(&input.task_keys)?;
    // Member keys are not pre-validated here: the store returns per-item
    // `blocked[]` reasons (NOT_FOUND / VALIDATION_ERROR) in request
    // order, per §3.10. Only the transport shape is checked above.
    let store = state.store.clone();
    let response = blocking(move || {
        let keys: Vec<&str> = input.task_keys.iter().map(String::as_str).collect();
        store.dispatch_tasks(labels.audit(), &slug, &keys)
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn claim_task(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<ClaimBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let store = state.store.clone();
    let response = blocking(move || {
        store.claim_task(
            labels.audit(),
            &slug,
            &task_key,
            input.agent_name.as_deref(),
        )
    })
    .await?;
    Ok(write_response(response))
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
    if let Some(ambiguity) = input.ambiguity {
        body.insert("ambiguity".to_owned(), json!(ambiguity));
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

pub(crate) async fn flag_ambiguity(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<AmbiguityBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let store = state.store.clone();
    let response =
        blocking(move || store.flag_ambiguity(labels.audit(), &slug, &task_key, &input.reason))
            .await?;
    Ok(write_response(response))
}

pub(crate) async fn evaluate_task(
    State(state): State<AppState>,
    JsonPath((slug, task_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(_input): ConfirmJson<EmptyBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<TaskKey>(&task_key)?;
    let store = state.store.clone();
    let response = blocking(move || store.evaluate_task(labels.audit(), &slug, &task_key)).await?;
    Ok(write_response(shape_evaluate(response)))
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
    if let Some(score) = input.score {
        body.insert("score".to_owned(), json!(score));
    }
    if let Some(summary) = &input.summary {
        body.insert("summary".to_owned(), json!(summary));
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

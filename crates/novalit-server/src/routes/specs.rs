//! §3.4 specs, requirements, and acceptance criteria.
use super::{
    AppState, AuditLabels, ConfirmBody, ConfirmJson, JsonPath, QueryParams, blocking, check_array,
    check_key, check_slug, check_unique, detail_response, list_response, parse_rev, write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{extract::State, response::Response as HttpResponse};
use novalit_core::types::{AcKey, ReqKey, SpecKey};
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CreateSpec {
    title: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DraftRevision {
    content: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ApproveRevision {
    confirm: Option<bool>,
    note: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct UpsertRequirement {
    req_key: Option<String>,
    title: String,
    body: String,
}

#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct CriterionBody {
    ac_key: Option<String>,
    kind: String,
    description: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SetCriteria {
    mode: String,
    criteria: Vec<CriterionBody>,
}

fn criterion_value(input: &CriterionBody) -> Value {
    let mut object = Map::new();
    if let Some(key) = &input.ac_key {
        object.insert("ac_key".to_owned(), json!(key));
    }
    object.insert("kind".to_owned(), json!(input.kind));
    object.insert("description".to_owned(), json!(input.description));
    Value::Object(object)
}

pub(crate) async fn list_specs(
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
        blocking(move || store.list_specs(&slug, status.as_deref(), limit, cursor.as_deref()))
            .await?;
    list_response(envelope)
}

pub(crate) async fn create_spec(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<CreateSpec>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let store = state.store.clone();
    let response =
        blocking(move || store.create_spec(labels.audit(), &slug, &input.title, &input.content))
            .await?;
    Ok(write_response(response))
}

pub(crate) async fn show_spec(
    State(state): State<AppState>,
    JsonPath((slug, spec_key)): JsonPath<(String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["rev"])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&spec_key)?;
    let rev = match query.opt("rev")? {
        Some(raw) => Some(parse_rev(raw)?),
        None => None,
    };
    let store = state.store.clone();
    let shown_slug = slug.clone();
    let value = blocking(move || store.show_spec(&slug, &spec_key, rev)).await?;
    Ok(detail_response(value, Some(&shown_slug)))
}

pub(crate) async fn draft_revision(
    State(state): State<AppState>,
    JsonPath((slug, spec_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<DraftRevision>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&spec_key)?;
    let store = state.store.clone();
    let response =
        blocking(move || store.draft_spec(labels.audit(), &slug, &spec_key, &input.content))
            .await?;
    Ok(write_response(response))
}

pub(crate) async fn impact(
    State(state): State<AppState>,
    JsonPath((slug, spec, rev)): JsonPath<(String, String, String)>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&spec)?;
    let rev = parse_rev(&rev)?;
    let shown = slug.clone();
    let data = blocking(move || state.store.spec_impact(&slug, &spec, rev)).await?;
    Ok(detail_response(data, Some(&shown)))
}

pub(crate) async fn approve_revision(
    State(state): State<AppState>,
    JsonPath((slug, spec_key, rev_raw)): JsonPath<(String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<ApproveRevision>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&spec_key)?;
    let rev = parse_rev(&rev_raw)?;
    let confirm = input.confirm.unwrap_or(false);
    let store = state.store.clone();
    let response = blocking(move || {
        store.approve_spec(
            labels.audit(),
            &slug,
            &spec_key,
            rev,
            confirm,
            input.note.as_deref(),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn upsert_requirement(
    State(state): State<AppState>,
    JsonPath((slug, spec_key, rev_raw)): JsonPath<(String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<UpsertRequirement>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&spec_key)?;
    let rev = parse_rev(&rev_raw)?;
    if let Some(key) = &input.req_key {
        check_key::<ReqKey>(key)?;
    }
    let store = state.store.clone();
    let response = blocking(move || {
        store.upsert_requirement(
            labels.audit(),
            &slug,
            &spec_key,
            rev,
            input.req_key.as_deref(),
            &input.title,
            &input.body,
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn remove_requirement(
    State(state): State<AppState>,
    JsonPath((slug, spec_key, rev_raw, req_key)): JsonPath<(String, String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<ConfirmBody>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<SpecKey>(&spec_key)?;
    let rev = parse_rev(&rev_raw)?;
    check_key::<ReqKey>(&req_key)?;
    let confirm = input.confirm.unwrap_or(false);
    let store = state.store.clone();
    let response = blocking(move || {
        store.remove_requirement(labels.audit(), &slug, &spec_key, rev, &req_key, confirm)
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn set_criteria(
    State(state): State<AppState>,
    JsonPath((slug, req_key)): JsonPath<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<SetCriteria>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<ReqKey>(&req_key)?;
    check_array(&input.criteria)?;
    let present_ac_keys: Vec<String> = input
        .criteria
        .iter()
        .filter_map(|criterion| criterion.ac_key.clone())
        .collect();
    check_unique(&present_ac_keys)?;
    for criterion in &input.criteria {
        if let Some(key) = &criterion.ac_key {
            check_key::<AcKey>(key)?;
        }
    }
    let items: Vec<Value> = input.criteria.iter().map(criterion_value).collect();
    let store = state.store.clone();
    let response =
        blocking(move || store.set_criteria(labels.audit(), &slug, &req_key, &input.mode, &items))
            .await?;
    Ok(write_response(response))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProposeRevision {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DecideRevision {
    decision: Option<String>,
    comment: Option<String>,
    confirm: Option<bool>,
}

pub(crate) async fn propose_revision(
    State(state): State<AppState>,
    JsonPath((slug, spec, rev)): JsonPath<(String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(_): ConfirmJson<ProposeRevision>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let rev = parse_rev(&rev)?;
    let response =
        blocking(move || state.store.propose_spec(labels.audit(), &slug, &spec, rev)).await?;
    Ok(write_response(response))
}

pub(crate) async fn decide_revision(
    State(state): State<AppState>,
    JsonPath((slug, spec, rev)): JsonPath<(String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    ConfirmJson(input): ConfirmJson<DecideRevision>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    let rev = parse_rev(&rev)?;
    let response = blocking(move || {
        state.store.decide_spec(
            labels.audit(),
            &slug,
            &spec,
            rev,
            input.decision.as_deref().unwrap_or_default(),
            input.comment.as_deref().unwrap_or_default(),
            input.confirm.unwrap_or(false),
        )
    })
    .await?;
    Ok(write_response(response))
}

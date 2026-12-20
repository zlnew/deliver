//! §3.4 specs, requirements, and acceptance criteria.
use super::{
    AppState, AuditLabels, QueryParams, blocking, check_key, check_slug, detail_response,
    list_response, parse_rev, write_response,
};
use crate::wire::{ApiError, StrictJson};
use axum::{
    extract::{Path, State},
    response::Response as HttpResponse,
};
use deliver_core::types::{AcKey, RefKey, ReqKey, SpecKey};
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
    ref_keys: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ConfirmBody {
    confirm: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CriterionBody {
    ac_key: Option<String>,
    kind: String,
    description: String,
    threshold: Option<f64>,
    borderline_min: Option<f64>,
    rule_json: Option<Value>,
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
    if let Some(threshold) = input.threshold {
        object.insert("threshold".to_owned(), json!(threshold));
    }
    if let Some(minimum) = input.borderline_min {
        object.insert("borderline_min".to_owned(), json!(minimum));
    }
    if let Some(rule) = &input.rule_json {
        object.insert("rule_json".to_owned(), rule.clone());
    }
    Value::Object(object)
}

pub(crate) async fn list_specs(
    State(state): State<AppState>,
    Path(slug): Path<String>,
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
    Path(slug): Path<String>,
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
    Path((slug, spec_key)): Path<(String, String)>,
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
    Path((slug, spec_key)): Path<(String, String)>,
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

pub(crate) async fn approve_revision(
    State(state): State<AppState>,
    Path((slug, spec_key, rev_raw)): Path<(String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<ApproveRevision>,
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
    Path((slug, spec_key, rev_raw)): Path<(String, String, String)>,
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
    if let Some(keys) = &input.ref_keys {
        for key in keys {
            check_key::<RefKey>(key)?;
        }
    }
    let store = state.store.clone();
    let response = blocking(move || {
        let refs: Option<Vec<&str>> = input
            .ref_keys
            .as_ref()
            .map(|keys| keys.iter().map(String::as_str).collect());
        store.upsert_requirement(
            labels.audit(),
            &slug,
            &spec_key,
            rev,
            input.req_key.as_deref(),
            &input.title,
            &input.body,
            refs.as_deref(),
        )
    })
    .await?;
    Ok(write_response(response))
}

pub(crate) async fn remove_requirement(
    State(state): State<AppState>,
    Path((slug, spec_key, rev_raw, req_key)): Path<(String, String, String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<ConfirmBody>,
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
    Path((slug, req_key)): Path<(String, String)>,
    labels: AuditLabels,
    query: QueryParams,
    StrictJson(input): StrictJson<SetCriteria>,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    check_slug(&slug)?;
    check_key::<ReqKey>(&req_key)?;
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

use super::{Mapping, TOOLS, envelope, schema::Input};
use crate::{
    routes::{blocking, internal, validation},
    wire::{ApiCode, ApiError},
};
use axum::{
    body::Body,
    http::{Method, Request},
    response::IntoResponse,
};
use serde_json::{Map, Value, json};

const INVALID_PARAMS: i32 = -32602;

impl Mapping {
    /// RPC errors are separate from domain failures, which are tool results.
    pub async fn call(&self, name: &str, args: Value) -> Result<Value, i32> {
        if !TOOLS.contains(&name) || !args.is_object() {
            return Err(INVALID_PARAMS);
        }
        let body = match self.invoke(name, args).await {
            Ok(value) => value,
            Err(error) => envelope(error.into_response()).await.map_err(|_| -32603)?,
        };
        Ok(json!({"isError":body["ok"]==false,"structuredContent":body,
            "content":[{"type":"text","text":body.to_string()}]}))
    }

    async fn invoke(&self, name: &str, mut args: Value) -> Result<Value, ApiError> {
        // AC-DLV-017: this precedes even project, audit and unknown-field
        // checks. Null means absent, as for REST ConfirmBody.
        if matches!(
            name,
            "task_answer"
                | "spec_decide"
                | "task_accept"
                | "req_remove"
                | "spec_approve"
                | "attention_resolve"
        ) {
            match args.get("confirm") {
                None | Some(Value::Null | Value::Bool(false)) => {
                    return Err(ApiCode::ConfirmRequired.into());
                }
                Some(Value::Bool(true)) => {}
                _ => return Err(validation()),
            }
        }
        let fields = args.as_object_mut().ok_or_else(validation)?;
        check_object(fields)?;
        let slug = if name == "project_list" {
            String::new()
        } else {
            let slug = take_string(fields, "project")?.ok_or_else(validation)?;
            self.project(&slug)?;
            slug
        };
        let actor = take_string(fields, "actor")?;
        let key = take_string(fields, "idempotency_key")?;
        let tagged = Value::Object(Map::from_iter([(name.to_owned(), args)]));
        let input: Input = serde_json::from_value(tagged).map_err(|_| validation())?;
        if let Input::LightGet { att_key } = input {
            if actor.is_some() || key.is_some() {
                return Err(validation());
            }
            use crate::client::{Args, Operation, Reply};
            let att = att_key.to_string();
            return match &self.backend {
                super::Backend::Local(store, _) => {
                    let store = store.clone();
                    let light = blocking(move || store.light(&slug, &att)).await?;
                    Ok(Reply::Light(light).envelope())
                }
                super::Backend::Proxy(client) => {
                    let mut args = Args::default();
                    args.path.insert("slug", slug);
                    args.path.insert("att_key", att);
                    Ok(super::proxy_response(
                        client.call(Operation::LightGet, args).await,
                    ))
                }
            };
        }
        if let Input::ProjectList { limit, cursor } = input {
            if actor.is_some() || key.is_some() {
                return Err(validation());
            }
            let limit = limit.unwrap_or(50);
            let store = match &self.backend {
                super::Backend::Local(store, _) => store.clone(),
                super::Backend::Proxy(client) => {
                    use crate::client::{Args, Operation};
                    if !(1..=200).contains(&limit) {
                        return Err(validation());
                    }
                    let mut args = Args::default();
                    if let Some(slug) = &self.restriction {
                        // One active project at most: never page through other projects.
                        self.project(slug)?;
                        if cursor.is_some() {
                            return Err(validation());
                        }
                        args.path.insert("slug", slug.clone());
                        let body =
                            super::proxy_response(client.call(Operation::ProjectGet, args).await);
                        let mut projects = Vec::new();
                        if body["ok"] == true {
                            if body["data"]["slug"] != *slug {
                                return Err(internal());
                            }
                            if body["data"]["archived_at"].is_null() {
                                projects.push(body["data"].clone());
                            }
                        } else if body["error"]["code"] != "NOT_FOUND" {
                            return Ok(body);
                        }
                        return Ok(
                            json!({"ok":true,"data":{"projects":projects},"meta":{"project":null,"next_cursor":null}}),
                        );
                    }
                    args.query.push(("limit", limit.to_string()));
                    if let Some(cursor) = cursor {
                        args.query.push(("cursor", cursor));
                    }
                    return Ok(super::proxy_response(
                        client.call(Operation::ProjectList, args).await,
                    ));
                }
            };
            let restriction = self.restriction.clone();
            return blocking(move || {
                store.list_projects(restriction.as_deref(), limit, cursor.as_deref())
            })
            .await;
        }
        let (method, path, params) = route(input)?;
        let mut request = Request::builder().method(method.clone());
        let mut uri = format!("/api/v1/projects/{slug}/{path}");
        let body = if method == Method::GET {
            if actor.is_some() || key.is_some() {
                return Err(validation());
            }
            let mut query = reqwest::Url::parse("http://localhost/").map_err(|_| internal())?;
            for (k, v) in params.as_object().ok_or_else(internal)? {
                if !v.is_null() {
                    query
                        .query_pairs_mut()
                        .append_pair(k, &v.as_str().map_or_else(|| v.to_string(), str::to_owned));
                }
            }
            if let Some(pairs) = query.query() {
                uri.push('?');
                uri.push_str(pairs);
            }
            Body::empty()
        } else {
            request = request
                .header("x-novalit-source", "mcp")
                .header("x-novalit-actor", actor.as_deref().unwrap_or(&self.client))
                .header("content-type", "application/json");
            if let Some(key) = key {
                request = request.header("idempotency-key", key);
            }
            Body::from(params.to_string())
        };
        self.execute(request.uri(uri).body(body).map_err(|_| validation())?)
            .await
    }
}

fn take_string(fields: &mut Map<String, Value>, key: &str) -> Result<Option<String>, ApiError> {
    match fields.remove(key) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        _ => Err(validation()),
    }
}

// Serde treats null as omission and can accept positional arrays for
// structs. Neither is part of the tool grammar.
fn check_object(fields: &Map<String, Value>) -> Result<(), ApiError> {
    if fields.values().any(Value::is_null) {
        return Err(validation());
    }
    for key in ["tasks", "criteria"] {
        if let Some(Value::Array(entries)) = fields.get(key) {
            for item in entries {
                let item = item.as_object().ok_or_else(validation)?;
                if item.values().any(Value::is_null) {
                    return Err(validation());
                }
            }
        }
    }
    Ok(())
}

macro_rules! fields {
    ($($field:ident),*) => { json!({$(stringify!($field):$field),*}) };
}

// All interpolated path components are typed human keys or integers.
// Array, limit, state, idempotency and business checks stay in REST/store.
fn route(input: Input) -> Result<(Method, String, Value), ApiError> {
    use Input::*;
    Ok(match input {
        ProjectList { .. } | LightGet { .. } => return Err(internal()),
        SpecDraft {
            title,
            spec_key,
            content,
        } => match (title, spec_key) {
            (Some(title), None) => (Method::POST, "specs".into(), fields!(title, content)),
            (None, Some(key)) => (
                Method::POST,
                format!("specs/{key}/revisions"),
                fields!(content),
            ),
            _ => return Err(validation()),
        },
        ReqUpsert {
            spec_key,
            rev,
            title,
            body,
            req_key,
        } => (
            Method::POST,
            format!("specs/{spec_key}/revisions/{rev}/reqs"),
            fields!(title, body, req_key),
        ),
        ReqRemove {
            spec_key,
            rev,
            req_key,
            confirm,
        } => (
            Method::DELETE,
            format!("specs/{spec_key}/revisions/{rev}/reqs/{req_key}"),
            fields!(confirm),
        ),
        CriteriaSet {
            req_key,
            mode,
            criteria,
        } => (
            Method::PUT,
            format!("reqs/{req_key}/criteria"),
            fields!(mode, criteria),
        ),
        SpecPropose { spec_key, rev } => (
            Method::POST,
            format!("specs/{spec_key}/revisions/{rev}/propose"),
            json!({}),
        ),
        SpecDecide {
            spec_key,
            rev,
            decision,
            comment,
            confirm,
        } => (
            Method::POST,
            format!("specs/{spec_key}/revisions/{rev}/decide"),
            fields!(decision, comment, confirm),
        ),
        TaskAsk { task_key, question } => (
            Method::POST,
            format!("tasks/{task_key}/ask"),
            fields!(question),
        ),
        TaskAnswer {
            task_key,
            answer,
            confirm,
        } => (
            Method::POST,
            format!("tasks/{task_key}/answer"),
            fields!(answer, confirm),
        ),
        SpecApprove {
            spec_key,
            rev,
            confirm,
            note,
        } => (
            Method::POST,
            format!("specs/{spec_key}/revisions/{rev}/approve"),
            fields!(confirm, note),
        ),
        SpecGet { spec_key, rev } => (Method::GET, format!("specs/{spec_key}"), fields!(rev)),
        TaskPlan {
            spec_key,
            rev,
            tasks,
        } => (Method::POST, "tasks".into(), fields!(spec_key, rev, tasks)),
        TaskList {
            state,
            spec_key,
            limit,
            cursor,
        } => (
            Method::GET,
            "tasks".into(),
            fields!(state, spec_key, limit, cursor),
        ),
        TaskAccept {
            task_key,
            comment,
            confirm,
        } => (
            Method::POST,
            format!("tasks/{task_key}/accept"),
            fields!(comment, confirm),
        ),
        TaskGet { task_key } => (Method::GET, format!("tasks/{task_key}"), json!({})),
        TaskSubmitArtifact {
            task_key,
            artifact_uri,
            artifact_text,
            artifact_hash,
            summary,
        } => (Method::POST, format!("tasks/{task_key}/artifact"), {
            // Preserve the old body when the optional copy was omitted.
            let mut body = fields!(artifact_uri, artifact_hash, summary);
            if let Some(text) = artifact_text {
                body["artifact_text"] = Value::String(text);
            }
            body
        }),
        AttestSubmit {
            task_key,
            ac_key,
            artifact_hash,
            status,
            summary,
            evidence_uri,
            attestor,
            light,
        } => (Method::POST, format!("tasks/{task_key}/attestations"), {
            let mut body = fields!(
                ac_key,
                artifact_hash,
                status,
                summary,
                evidence_uri,
                attestor
            );
            if let Some(text) = light {
                body["light"] = json!({"text":text});
            }
            body
        }),
        AttentionList {
            status,
            limit,
            cursor,
        } => (
            Method::GET,
            "attention".into(),
            fields!(status, limit, cursor),
        ),
        AttentionResolve {
            attention_key,
            decision,
            confirm,
            comment,
            to_rev,
            ac_keys,
        } => {
            // §4 conditional input schema applies before lookup, including
            // when the attention item does not exist. Eligibility stays in core.
            use novalit_core::types::AttentionDecision::RepinSpec;
            let repin = decision == RepinSpec;
            if repin != to_rev.is_some()
                || repin != ac_keys.is_some()
                || to_rev.is_some_and(|rev| rev < 1)
            {
                return Err(validation());
            }
            (
                Method::POST,
                format!("attention/{attention_key}/resolve"),
                json!({
                    "decision":decision,"confirm":confirm,
                    "comment":comment,"to_rev":to_rev,"ac_keys":ac_keys
                }),
            )
        }
    })
}

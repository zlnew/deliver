use super::Mapping;
use crate::routes::QueryParams;
use axum::{body::Body, extract::FromRequestParts, http::Request};
use deliver_core::types::{GrtKey, RefKey, SpecKey, TaskKey};

const MISSING: i32 = -32002;
const JSON: &str = "application/json";
const MARKDOWN: &str = "text/markdown";
pub const RESOURCES: &[(&str, &str)] = &[
    ("deliver://{project}/overview", JSON),
    ("deliver://{project}/refs", JSON),
    ("deliver://{project}/refs/{ref_key}", MARKDOWN),
    ("deliver://{project}/specs/{spec_key}", MARKDOWN),
    ("deliver://{project}/tasks/{task_key}", JSON),
    ("deliver://{project}/attention", JSON),
    ("deliver://{project}/grants/{grant_key}", JSON),
];

impl Mapping {
    /// Only canonical keys can enter REST paths; never forward an arbitrary
    /// caller path, method or filter to the router.
    pub async fn read(&self, uri: &str) -> Result<(&'static str, String), i32> {
        let rest = uri.strip_prefix("deliver://").ok_or(MISSING)?;
        if rest.contains('#') {
            return Err(MISSING);
        }
        let (path, query) = rest
            .split_once('?')
            .map_or((rest, None), |(p, q)| (p, Some(q)));
        let (slug, suffix) = path.split_once('/').ok_or(MISSING)?;
        self.project(slug).map_err(|_| MISSING)?;
        let parts: Vec<_> = suffix.split('/').collect();
        let base = format!("/api/v1/projects/{slug}");
        let (mut path, markdown) = match parts.as_slice() {
            ["overview"] => (base, None),
            ["refs"] | ["attention"] => (format!("{base}/{suffix}"), None),
            ["refs", key] if key.parse::<RefKey>().is_ok() => {
                (format!("{base}/{suffix}"), Some("text_excerpt"))
            }
            ["specs", key] if key.parse::<SpecKey>().is_ok() => {
                (format!("{base}/{suffix}"), Some("content"))
            }
            ["tasks", key] if key.parse::<TaskKey>().is_ok() => (format!("{base}/{suffix}"), None),
            ["grants", key] if key.parse::<GrtKey>().is_ok() => (format!("{base}/{suffix}"), None),
            _ => return Err(MISSING),
        };
        if let Some(raw) = query {
            if !matches!(suffix, "refs" | "attention") {
                return Err(MISSING);
            }
            path.push('?');
            path.push_str(raw);
            let (mut parts, _) = Request::get(&path)
                .body(())
                .map_err(|_| MISSING)?
                .into_parts();
            let params = QueryParams::from_request_parts(&mut parts, &())
                .await
                .map_err(|_| MISSING)?;
            params
                .ensure_only(&["limit", "cursor"])
                .map_err(|_| MISSING)?;
        }
        if suffix == "attention" {
            path.push(if query.is_some() { '&' } else { '?' });
            path.push_str("status=OPEN");
        }
        let request = Request::get(path)
            .body(Body::empty())
            .map_err(|_| MISSING)?;
        let mut body = self.execute(request).await.map_err(|_| -32603)?;
        if body["error"]["code"] == "NOT_FOUND" {
            return Err(MISSING);
        }
        let Some(field) = markdown else {
            return Ok((JSON, body.to_string()));
        };
        if body["ok"] != true {
            return Err(-32603);
        }
        let data = &mut body["data"];
        let fields = data.as_object_mut().ok_or(-32603)?;
        let text = fields.remove(field).ok_or(-32603)?;
        // REST §6.7: revision history belongs to spec_get, not the frozen
        // Markdown metadata for the latest revision.
        if field == "content" {
            fields.remove("revisions");
        }
        let title = data["title"].as_str().ok_or(-32603)?;
        let content = text.as_str().unwrap_or_default();
        let metadata = serde_json::to_string_pretty(data).map_err(|_| -32603)?;
        Ok((
            MARKDOWN,
            format!("# {title}\n\n~~~json\n{metadata}\n~~~\n\n{content}"),
        ))
    }
}

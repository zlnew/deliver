//! Single-shot REST transport shared by CLI and MCP. No local backend.
use crate::routes;
use ClientError::{Protocol, Unreachable, Usage};
use reqwest::{
    Method, Url,
    header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue},
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fmt, time::Duration};

#[derive(Debug, Clone, Copy, Default)]
pub enum Source {
    #[default]
    Cli,
    Mcp,
    Web,
}

pub struct ClientConfig {
    /// Server root (optionally with a deployment prefix), without /api/v1.
    pub base_url: String,
    pub token: Option<String>,
    pub actor: Option<String>,
    pub source: Source,
    pub timeout: Duration,
}
impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            base_url: String::new(),
            token: None,
            actor: None,
            source: Source::Cli,
            timeout: Duration::from_secs(30),
        }
    }
}
impl fmt::Debug for ClientConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClientConfig")
            .field("source", &self.source)
            .field("timeout", &self.timeout)
            .finish_non_exhaustive()
    }
}

#[derive(Default)]
pub struct Args {
    pub path: BTreeMap<&'static str, String>,
    pub query: Vec<(&'static str, String)>,
    pub body: Option<Value>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug)]
pub enum Reply {
    Json {
        data: Value,
        meta: Value,
        replayed: bool,
    },
    Markdown(String),
    Light(novalit_core::light::Light),
}
impl Reply {
    pub fn envelope(&self) -> Value {
        match self {
            Self::Json { data, meta, .. } => json!({"ok":true,"data":data,"meta":meta}),
            Self::Light(light) => {
                let mut data = json!({"kind":light.kind,"size_bytes":light.bytes.len()});
                if let Some(text) = light.text() {
                    data["text"] = json!(text);
                }
                json!({"ok":true,"data":data,"meta":{"project":null,"next_cursor":null}})
            }
            Self::Markdown(text) => {
                json!({"ok":true,"data":{"markdown":text},"meta":{"project":null,"next_cursor":null}})
            }
        }
    }
}

#[derive(thiserror::Error)]
pub enum ClientError {
    #[error("{0}")]
    Usage(&'static str),
    #[error("daemon unreachable")]
    Unreachable,
    #[error("API error ({status})")]
    Api {
        status: u16,
        code: String,
        message: String,
        details: Option<Value>,
    },
    #[error("invalid daemon response")]
    Protocol,
}
// API fields are untrusted and may echo secrets. Never log them implicitly.
impl fmt::Debug for ClientError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}
impl ClientError {
    /// Daemon replies are untrusted. Only forward the typed, bounded
    /// diagnostics defined for stored copies and grant verification.
    pub fn safe_details(&self) -> Option<Value> {
        let Self::Api {
            details: Some(Value::Object(details)),
            ..
        } = self
        else {
            return None;
        };
        let mut safe = serde_json::Map::new();
        for key in [
            "field",
            "reason",
            "at",
            "expected",
            "received",
            "limit_bytes",
            "grant_key",
            "replacement_rev",
        ] {
            let Some(value) = details.get(key) else {
                continue;
            };
            let valid = match (key, value) {
                ("field", Value::String(s)) => {
                    matches!(s.as_str(), "artifact_text" | "stored_copy")
                }
                ("expected" | "received", Value::String(s)) => {
                    s.len() == 64 && s.parse::<novalit_core::canonical::Sha256Hex>().is_ok()
                }
                ("grant_key", Value::String(s)) => {
                    s.len() <= 32 && s.parse::<novalit_core::types::GrtKey>().is_ok()
                }
                ("reason", Value::String(s)) => s == "OPEN_QUESTION",
                ("replacement_rev", n) => n.as_i64().is_some_and(|v| v > 0),
                ("limit_bytes", n) => n.is_u64(),
                _ => false,
            };
            if valid {
                safe.insert(key.into(), value.clone());
            }
        }
        (!safe.is_empty()).then_some(Value::Object(safe))
    }

    pub fn replacement_message(&self) -> Option<String> {
        use novalit_core::light::{DAMAGED, INVALID, MISSING};
        if let Self::Api { message, .. } = self
            && [MISSING, INVALID, DAMAGED].contains(&message.as_str())
        {
            return Some(message.clone());
        }
        if self.code() != "INVALID_TRANSITION" {
            return None;
        }
        if self.safe_details()?["reason"] == "OPEN_QUESTION" {
            return Some(novalit_store::StoreError::OpenQuestion.to_string());
        }
        let rev = self.safe_details()?["replacement_rev"].as_i64()?;
        Some(novalit_store::StoreError::ReplacedDraft(rev).to_string())
    }

    pub fn code(&self) -> &str {
        match self {
            Usage(_) => "VALIDATION_ERROR",
            Unreachable => "DAEMON_UNREACHABLE",
            Self::Api { code, .. } => code,
            Protocol => "INTERNAL_ERROR",
        }
    }
    pub fn exit_code(&self) -> u8 {
        match self.code() {
            "VALIDATION_ERROR" => 2,
            "UNAUTHORIZED" => 3,
            "CONFIRM_REQUIRED" => 4,
            "NOT_FOUND" => 5,
            "CONFLICT"
            | "INVALID_TRANSITION"
            | "SPEC_NOT_APPROVED"
            | "ARTIFACT_HASH_MISMATCH"
            | "IDEMPOTENCY_CONFLICT" => 6,
            "DAEMON_UNREACHABLE" => 7,
            _ => 1,
        }
    }
}

pub(crate) struct Route {
    pub(crate) method: Method,
    // Braced segments are the ordered path parameters.
    pub(crate) template: &'static str,
    pub(crate) query: &'static [&'static str],
    accepts: fn(Option<&Value>) -> bool,
}

fn required<T: DeserializeOwned>(body: Option<&Value>) -> bool {
    body.is_some_and(|v| v.is_object() && T::deserialize(v).is_ok())
}
fn optional<T: DeserializeOwned>(body: Option<&Value>) -> bool {
    body.is_none() || required::<T>(body)
}

// One inventory generates both the closed operation set and its lookup.
// The same deny_unknown_fields DTOs parse both ends, including nested items.
macro_rules! operations {
    ($($name:ident $method:ident $path:literal $query:expr $(, $kind:ident $dto:ident)?;)*) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Operation { $($name),* }

        impl Operation {
            pub(crate) const fn route(self) -> Route {
                match self {
                    $(Self::$name => Route {
                        method: Method::$method,
                        template: $path,
                        query: &$query,
                        accepts: operations!(@body $($kind $dto)?),
                    }),*
                }
            }
        }
    };
    (@body) => { |body| body.is_none() };
    (@body $kind:ident $dto:ident) => { $kind::<routes::$dto> };
}
operations! {
    Health GET "health" [];
    Doctor GET "doctor" [];
    ProjectList GET "projects" ["limit", "cursor"];
    ProjectCreate POST "projects" [], required CreateProject;
    ProjectGet GET "projects/{slug}" [];
    ProjectArchive POST "projects/{slug}/archive" [], optional ConfirmBody;
    SpecList GET "projects/{slug}/specs" ["status", "limit", "cursor"];
    SpecCreate POST "projects/{slug}/specs" [], required CreateSpec;
    SpecGet GET "projects/{slug}/specs/{spec_key}" ["rev"];
    SpecDraft POST "projects/{slug}/specs/{spec_key}/revisions" [], required DraftRevision;
    SpecPropose POST "projects/{slug}/specs/{spec_key}/revisions/{rev}/propose" [], optional ProposeRevision;
    SpecDecide POST "projects/{slug}/specs/{spec_key}/revisions/{rev}/decide" [], required DecideRevision;
    TaskAsk POST "projects/{slug}/tasks/{task_key}/ask" [], required AskBody;
    TaskAnswer POST "projects/{slug}/tasks/{task_key}/answer" [], required AnswerBody;
    SpecApprove POST "projects/{slug}/specs/{spec_key}/revisions/{rev}/approve" [], optional ApproveRevision;
    ReqUpsert POST "projects/{slug}/specs/{spec_key}/revisions/{rev}/reqs" [], required UpsertRequirement;
    ReqRemove DELETE "projects/{slug}/specs/{spec_key}/revisions/{rev}/reqs/{req_key}" [], optional ConfirmBody;
    CriteriaSet PUT "projects/{slug}/reqs/{req_key}/criteria" [], required SetCriteria;
    TaskList GET "projects/{slug}/tasks" ["state", "spec_key", "limit", "cursor"];
    TaskPlan POST "projects/{slug}/tasks" [], required PlanTasks;
    TaskGet GET "projects/{slug}/tasks/{task_key}" [];
    TaskSubmitArtifact POST "projects/{slug}/tasks/{task_key}/artifact" [], required ArtifactBody;
    TaskAccept POST "projects/{slug}/tasks/{task_key}/accept" [], required AcceptBody;
 TaskCancel POST "projects/{slug}/tasks/{task_key}/cancel" [], optional CancelBody;
    AttestList GET "projects/{slug}/tasks/{task_key}/attestations" ["include_voided", "limit", "cursor"];
    AttestSubmit POST "projects/{slug}/tasks/{task_key}/attestations" [], required AttestBody;
    AttentionList GET "projects/{slug}/attention" ["status", "limit", "cursor"];
    AttentionGet GET "projects/{slug}/attention/{attention_key}" [];
    AttentionResolve POST "projects/{slug}/attention/{attention_key}/resolve" [], optional ResolveWire;
    GrantList GET "projects/{slug}/grants" ["task_key", "limit", "cursor"];
    GrantGet GET "projects/{slug}/grants/{grant_key}" [];
    GrantVerify POST "projects/{slug}/grants/verify" [], optional VerifyBody;
    EventList GET "projects/{slug}/events" ["since", "limit", "cursor"];
    LightGet GET "projects/{slug}/results/{att_key}/light" [];
    ExportMarkdown GET "projects/{slug}/export/markdown" ["spec_key"];
    ListenerList GET "projects/{slug}/listeners" [];
    ListenerForget DELETE "projects/{slug}/listeners/{name}" [];
    ListenerAgain POST "projects/{slug}/listeners/{name}/again" [];
    ListenerSession POST "projects/{slug}/listeners/{name}/session" [], required ListenerAction;
}

#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    base: Url,
    headers: HeaderMap,
    timeout: Duration,
}

impl Client {
    pub(crate) fn with_actor(&self, actor: HeaderValue) -> Self {
        let mut client = self.clone();
        client.headers.insert("x-novalit-actor", actor);
        client
    }

    pub fn new(config: ClientConfig) -> Result<Self, ClientError> {
        const INVALID: ClientError = Usage("invalid server URL");
        let base = Url::parse(&config.base_url).map_err(|_| INVALID)?;
        let authority = config
            .base_url
            .split_once("://")
            .and_then(|(_, rest)| rest.split('/').next())
            .ok_or(Usage("missing server authority"))?;
        if !matches!(base.scheme(), "http" | "https")
            || base.query().is_some()
            || base.fragment().is_some()
            || !base.username().is_empty()
            || base.password().is_some()
            || authority.is_empty()
            || authority.contains('@')
            || config.base_url.contains('\\')
        {
            return Err(INVALID);
        }
        let mut headers = HeaderMap::new();
        if let Some(token) = config.token {
            let mut h = HeaderValue::from_str(&format!("Bearer {token}"))
                .map_err(|_| Usage("invalid token"))?;
            h.set_sensitive(true);
            headers.insert(AUTHORIZATION, h);
        }
        if let Some(actor) = config.actor {
            headers.insert(
                "x-novalit-actor",
                HeaderValue::from_str(&actor).map_err(|_| Usage("invalid actor"))?,
            );
        }
        headers.insert(
            "x-novalit-source",
            HeaderValue::from_static(match config.source {
                Source::Cli => "cli",
                Source::Mcp => "mcp",
                Source::Web => "web",
            }),
        );
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .map_err(|_| Unreachable)?;
        Ok(Self {
            http,
            base,
            headers,
            timeout: config.timeout,
        })
    }

    pub async fn call(&self, op: Operation, mut args: Args) -> Result<Reply, ClientError> {
        let route = op.route();
        if !(route.accepts)(args.body.as_ref()) {
            return Err(Usage("invalid body shape"));
        }
        let mut url = self.base.clone();
        let mut path = url.path().trim_end_matches('/').to_owned();
        path.push_str("/api/v1");
        for part in route.template.split('/') {
            path.push('/');
            if let Some(name) = part.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                let value = args
                    .path
                    .remove(name)
                    .ok_or(Usage("missing path parameter"))?;
                if matches!(value.as_str(), "" | "." | "..") || value.contains('/') {
                    return Err(Usage("invalid path segment"));
                }
                encode_segment(&mut path, &value);
            } else {
                path.push_str(part)
            }
        }
        if !args.path.is_empty() {
            return Err(Usage("unknown path parameter"));
        }
        url.set_path(&path);
        for (i, (name, value)) in args.query.iter().enumerate() {
            if !route.query.contains(name) || args.query[..i].iter().any(|(key, _)| key == name) {
                return Err(Usage("invalid query parameter"));
            }
            url.query_pairs_mut().append_pair(name, value);
        }
        let mut req = self
            .http
            .request(route.method, url)
            .timeout(self.timeout)
            .headers(self.headers.clone());
        if let Some(key) = args.idempotency_key {
            if op.route().method == Method::GET {
                return Err(Usage("unexpected idempotency key"));
            }
            if !(1..=128).contains(&key.len())
                || !key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
            {
                return Err(Usage("invalid idempotency key"));
            }
            req = req.header("idempotency-key", key);
        }
        if let Some(body) = args.body {
            req = req.json(&body)
        }
        let request = req.build().map_err(|_| Usage("invalid request"))?;
        let response = self.http.execute(request).await.map_err(|_| Unreachable)?;
        decode(op, response).await
    }
}

fn encode_segment(path: &mut String, value: &str) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            path.push(char::from(b))
        } else {
            path.push('%');
            path.push(char::from(HEX[(b >> 4) as usize]));
            path.push(char::from(HEX[(b & 15) as usize]));
        }
    }
}

async fn decode(op: Operation, mut response: reqwest::Response) -> Result<Reply, ClientError> {
    const MAX: usize = 8 * 1024 * 1024;
    let status = response.status();
    // A restarting listener endpoint may return a bare gateway error.
    if op == Operation::ListenerSession && status.is_server_error() {
        return Err(Unreachable);
    }
    let light = status == 200 && op == Operation::LightGet;
    let markdown = status == 200 && op == Operation::ExportMarkdown;
    let expected = if markdown {
        "text/markdown"
    } else {
        "application/json"
    };
    let mime = crate::auth::single(response.headers(), CONTENT_TYPE.as_str())
        .map_err(|_| Protocol)?
        .and_then(|s| s.split(';').next())
        .ok_or(Protocol)?;
    if (!light && !mime.trim().eq_ignore_ascii_case(expected))
        || response.content_length().is_some_and(|n| n > MAX as u64)
    {
        return Err(Protocol);
    }
    let mime = mime.trim().to_owned();
    let replayed = response
        .headers()
        .get("x-idempotent-replay")
        .is_some_and(|v| v == "true");
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| {
        if e.is_timeout() || op == Operation::ListenerSession {
            Unreachable
        } else {
            Protocol
        }
    })? {
        if chunk.len() > MAX - bytes.len() {
            return Err(Protocol);
        }
        bytes.extend_from_slice(&chunk);
    }
    if light {
        let copy = novalit_core::light::Light::from_bytes(bytes).map_err(|_| Protocol)?;
        if copy.mime().split(';').next() != Some(mime.as_str()) {
            return Err(Protocol);
        }
        return Ok(Reply::Light(copy));
    }
    if markdown {
        return String::from_utf8(bytes)
            .map(Reply::Markdown)
            .map_err(|_| Protocol);
    }
    let mut v = novalit_core::canonical::parse_strict(&bytes).map_err(|_| Protocol)?;
    if status == 200
        && v["ok"] == true
        && v["data"].is_object()
        && ["project", "next_cursor"].iter().all(|k| {
            v["meta"]
                .get(k)
                .is_some_and(|x| x.is_null() || x.is_string())
        })
    {
        return Ok(Reply::Json {
            data: v["data"].take(),
            meta: v["meta"].take(),
            replayed,
        });
    }
    if (status.is_client_error() || status.is_server_error()) && v["ok"] == false {
        let error = &v["error"];
        return Err(ClientError::Api {
            status: status.as_u16(),
            code: error["code"].as_str().ok_or(Protocol)?.into(),
            message: error["message"].as_str().ok_or(Protocol)?.into(),
            details: error.get("details").cloned(),
        });
    }
    Err(Protocol)
}

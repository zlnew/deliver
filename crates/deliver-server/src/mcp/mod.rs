//! One mapping per negotiated client. Transports share discovery and execution.
mod http;
mod stdio;
pub use http::mcp_http_router;
/// Loopback listener for the CLI when no MCP bind is supplied.
pub const DEFAULT_MCP_BIND: std::net::SocketAddr = std::net::SocketAddr::V4(
    std::net::SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, 7421),
);
use crate::client::{Args, Client, ClientConfig, ClientError, Operation, Source};
use serde_json::json;
pub use stdio::serve_stdio;
mod resources;
mod schema;
mod tools;

pub use resources::RESOURCES;
pub use schema::TOOLS;

use crate::{
    routes::{self, AppState, internal, validation},
    wire::ApiError,
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
    response::Response,
};
use deliver_store::Store;
use serde_json::Value;
use std::sync::Arc;
use tower::ServiceExt;

#[derive(Clone)]
enum Backend {
    Local(Arc<Store>, Router),
    Proxy(Arc<Client>),
}
#[derive(Clone)]
pub struct Mapping {
    backend: Backend,
    restriction: Option<String>,
    client: String,
}

impl Mapping {
    pub fn new(store: Arc<Store>, restriction: Option<&str>, client: &str) -> Self {
        // Invoke the existing REST handlers in process. No network or bearer
        // handling here: authentication belongs to the enclosing transport.
        let routes = routes::api_router(AppState::new(store.clone()))
            .layer(axum::middleware::from_fn(crate::auth::validate_key));
        Self {
            backend: Backend::Local(store, routes),
            restriction: restriction.map(str::to_owned),
            client: client.to_owned(),
        }
    }

    pub fn proxy(mut config: ClientConfig, restriction: Option<&str>) -> Result<Self, ClientError> {
        config.source = Source::Mcp;
        config.actor = None;
        Ok(Self {
            backend: Backend::Proxy(Arc::new(Client::new(config)?)),
            restriction: restriction.map(str::to_owned),
            client: String::new(),
        })
    }

    fn project(&self, slug: &str) -> Result<(), ApiError> {
        routes::check_slug(slug)?;
        if self.restriction.as_deref().is_some_and(|s| s != slug) {
            return Err(validation());
        }
        Ok(())
    }

    async fn execute(&self, request: Request<Body>) -> Result<Value, ApiError> {
        let routes = match &self.backend {
            Backend::Local(_, routes) => routes,
            Backend::Proxy(client) => return forward(client, request).await,
        };
        let response = routes
            .clone()
            .oneshot(request)
            .await
            .map_err(|_| internal())?;
        envelope(response).await
    }
}

async fn envelope(response: Response) -> Result<Value, ApiError> {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .map_err(|_| internal())?;
    serde_json::from_slice(&bytes).map_err(|_| internal())
}

// Only map requests built by the validated tool/resource projections.
// Reuse the REST client's closed templates, DTOs, and no-retry policy.
async fn forward(client: &Client, request: Request<Body>) -> Result<Value, ApiError> {
    use Operation::*;
    let (parts, body) = request.into_parts();
    let path = parts
        .uri
        .path()
        .strip_prefix("/api/v1/")
        .ok_or_else(internal)?;
    let ops = [
        ProjectGet,
        FlowGet,
        FlowSet,
        StepDone,
        StepBeat,
        StepNext,
        RefList,
        RefGet,
        RefUpsert,
        SpecGet,
        SpecCreate,
        SpecDraft,
        SpecApprove,
        ReqUpsert,
        ReqRemove,
        CriteriaSet,
        TaskPlan,
        TaskList,
        TaskGet,
        TaskDispatch,
        TaskClaim,
        TaskSubmitArtifact,
        TaskFlagAmbiguity,
        AttestSubmit,
        TaskEvaluate,
        AttentionList,
        AttentionResolve,
        GrantGet,
    ];
    for op in ops {
        let route = op.route();
        if route.method != parts.method
            || route.template.split('/').count() != path.split('/').count()
        {
            continue;
        }
        let mut args = Args::default();
        if !route
            .template
            .split('/')
            .zip(path.split('/'))
            .all(|(k, v)| {
                if let Some(key) = k.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                    args.path.insert(key, v.to_owned());
                    true
                } else {
                    k == v
                }
            })
        {
            continue;
        }
        let mut url = reqwest::Url::parse("http://localhost/").map_err(|_| internal())?;
        url.set_query(parts.uri.query());
        for (k, v) in url.query_pairs() {
            let key = route
                .query
                .iter()
                .find(|&&key| key == k)
                .ok_or_else(validation)?;
            args.query.push((key, v.into_owned()));
        }
        if parts.method != axum::http::Method::GET {
            let bytes = to_bytes(body, 1024 * 1024)
                .await
                .map_err(|_| validation())?;
            args.body = Some(serde_json::from_slice(&bytes).map_err(|_| validation())?);
            args.idempotency_key = crate::auth::single(&parts.headers, "idempotency-key")
                .map_err(|_| validation())?
                .map(str::to_owned);
        }
        let attributed = parts
            .headers
            .get("x-deliver-actor")
            .map(|h| client.with_actor(h.clone()));
        return Ok(proxy_response(
            attributed.as_ref().unwrap_or(client).call(op, args).await,
        ));
    }
    Err(internal())
}

#[test]
fn a3_safe_error_details() {
    let render = |status, code: &str, details| {
        let err = ClientError::Api {
            status,
            code: code.to_owned(),
            message: "untrusted".into(),
            details: Some(details),
        };
        let value = proxy_response(Err(err));
        assert!(!value.to_string().contains("untrusted"));
        value["error"]["details"].clone()
    };
    for field in ["artifact_text", "stored_copy"] {
        let details = json!({"field":field,"expected":"a".repeat(64),"received":"b".repeat(64)});
        assert_eq!(
            render(409, "ARTIFACT_HASH_MISMATCH", details.clone()),
            details
        );
    }
    let size = json!({"field":"artifact_text","limit_bytes":262144});
    assert_eq!(render(400, "VALIDATION_ERROR", size.clone()), size);
    assert_eq!(
        render(
            409,
            "CONFLICT",
            json!({
                "grant_key":"GRT-001","other":"untrusted","expected":["untrusted"],
                "field":"x".repeat(1024),"limit_bytes":false,"received":{"nested":1}
            })
        ),
        json!({"grant_key":"GRT-001"})
    );
}

fn proxy_response(response: Result<crate::client::Reply, ClientError>) -> Value {
    match response {
        Ok(reply) => reply.envelope(),
        Err(err) => {
            let code = match err.code() {
                c @ ("VALIDATION_ERROR"
                | "UNAUTHORIZED"
                | "CONFIRM_REQUIRED"
                | "NOT_FOUND"
                | "CONFLICT"
                | "INVALID_TRANSITION"
                | "ARTIFACT_HASH_MISMATCH"
                | "TAKEN_BY_OTHER"
                | "TIME_IS_UP"
                | "ANSWER_NOT_ALLOWED"
                | "IDEMPOTENCY_CONFLICT"
                | "SPEC_NOT_APPROVED"
                | "DEPENDENCY_UNMET"
                | "DAEMON_UNREACHABLE") => c,
                _ => "INTERNAL_ERROR",
            };
            json!({"ok":false,"error":{"code":code,"message":"Daemon request failed","details":err.safe_details()}})
        }
    }
}

use rmcp::{ErrorData, RoleServer, ServerHandler, model::*, service::RequestContext};
use std::{borrow::Cow, sync::OnceLock};
type Context = RequestContext<RoleServer>;

struct Session {
    mapping: Mapping,
    client: OnceLock<String>,
}
impl Session {
    fn new(mapping: Mapping) -> Self {
        Self {
            mapping,
            client: OnceLock::new(),
        }
    }
}

fn rpc_error(code: i32) -> ErrorData {
    let message = match code {
        -32602 => "Invalid parameters",
        -32002 => "Resource not found",
        _ => "Internal error",
    };
    ErrorData::new(ErrorCode(code), message, None)
}

impl ServerHandler for Session {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .build(),
        )
        .with_protocol_version(ProtocolVersion::V_2025_11_25)
        .with_server_info(Implementation::new("deliver", env!("CARGO_PKG_VERSION")))
    }
    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        Cow::Owned(vec![ProtocolVersion::V_2025_11_25])
    }
    async fn initialize(
        &self,
        p: InitializeRequestParams,
        ctx: Context,
    ) -> Result<InitializeResult, ErrorData> {
        self.client
            .set(p.client_info.name.clone())
            .map_err(|_| ErrorData::invalid_request("Duplicate initialize", None))?;
        ctx.peer.set_peer_info(p.clone());
        self.negotiate_initialize(&p)
    }
    // The SDK decodes some ill-shaped known requests as custom methods.
    async fn on_custom_request(
        &self,
        p: CustomRequest,
        _: Context,
    ) -> Result<CustomResult, ErrorData> {
        match p.method.as_str() {
            "initialize"
            | "ping"
            | "tools/list"
            | "tools/call"
            | "resources/list"
            | "resources/templates/list"
            | "resources/read" => Err(rpc_error(-32602)),
            _ => Err(ErrorData::new(
                ErrorCode::METHOD_NOT_FOUND,
                "Method not found",
                None,
            )),
        }
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(schema::discovery()))
    }
    async fn call_tool(
        &self,
        p: CallToolRequestParams,
        _: Context,
    ) -> Result<CallToolResponse, ErrorData> {
        let mut mapping = self.mapping.clone();
        mapping.client = self.client.get().ok_or_else(|| rpc_error(-32602))?.clone();
        let result = mapping
            .call(&p.name, Value::Object(p.arguments.unwrap_or_default()))
            .await
            .map_err(rpc_error)?;
        serde_json::from_value::<CallToolResult>(result)
            .map(Into::into)
            .map_err(|_| rpc_error(-32603))
    }
    async fn list_resources(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListResourcesResult, ErrorData> {
        Ok(ListResourcesResult::with_all_items(Vec::new()))
    }
    async fn list_resource_templates(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListResourceTemplatesResult, ErrorData> {
        let descriptions = [
            "Project statistics and latest grants",
            "Registered reference metadata",
            "Reference metadata and excerpt",
            "Latest spec revision",
            "Task, criteria, attestations and grant",
            "Open attention items",
            "Immutable grant and chain pointers",
        ];
        Ok(ListResourceTemplatesResult::with_all_items(
            RESOURCES
                .iter()
                .zip(descriptions)
                .map(|(&(uri, mime), description)| {
                    ResourceTemplate::new(uri, description)
                        .with_description(description)
                        .with_mime_type(mime)
                })
                .collect(),
        ))
    }
    async fn read_resource(
        &self,
        p: ReadResourceRequestParams,
        _: Context,
    ) -> Result<ReadResourceResponse, ErrorData> {
        let (mime, text) = self.mapping.read(&p.uri).await.map_err(rpc_error)?;
        Ok(ReadResourceResult::new(vec![
            ResourceContents::text(text, p.uri).with_mime_type(mime),
        ])
        .into())
    }
}

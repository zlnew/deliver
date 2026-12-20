use super::bounded;
use axum::{
    Router,
    extract::Request,
    http::StatusCode,
    middleware::{self, Next},
    response::Response,
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler, ServiceExt,
    model::*,
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::{
    io::{self, AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream},
    net::TcpListener,
};

type Context = RequestContext<RoleServer>;
const URI: &str = "fixture://sample";
#[derive(Default)]
struct Echo(AtomicBool);

impl ServerHandler for Echo {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .build(),
        )
        .with_protocol_version(ProtocolVersion::V_2025_11_25)
    }
    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        Cow::Owned(vec![ProtocolVersion::V_2025_11_25])
    }
    async fn initialize(
        &self,
        params: InitializeRequestParams,
        ctx: Context,
    ) -> Result<InitializeResult, ErrorData> {
        if self.0.swap(true, Ordering::SeqCst) {
            return Err(ErrorData::invalid_request("duplicate initialize", None));
        }
        ctx.peer.set_peer_info(params.clone());
        self.negotiate_initialize(&params)
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListToolsResult, ErrorData> {
        let schema = json!({"type":"object","properties":{"text":{"type":"string"}},"required":["text"],"additionalProperties":false});
        Ok(ListToolsResult::with_all_items(vec![Tool::new(
            "echo",
            "Return text",
            schema.as_object().unwrap().clone(),
        )]))
    }
    async fn call_tool(
        &self,
        p: CallToolRequestParams,
        _: Context,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = p.arguments.unwrap_or_default();
        if p.name != "echo" || args.len() != 1 || !args.get("text").is_some_and(Value::is_string) {
            return Err(ErrorData::invalid_params("expected echo text", None));
        }
        Ok(CallToolResult::structured(Value::Object(args)).into())
    }
    async fn list_resources(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListResourcesResult, ErrorData> {
        Ok(ListResourcesResult::with_all_items(vec![
            Resource::new(URI, "sample").with_mime_type("text/plain"),
        ]))
    }
    async fn read_resource(
        &self,
        p: ReadResourceRequestParams,
        _: Context,
    ) -> Result<ReadResourceResponse, ErrorData> {
        if p.uri != URI {
            return Err(ErrorData::invalid_params("unknown sample", None));
        }
        Ok(ReadResourceResult::new(vec![ResourceContents::text("sample", URI)]).into())
    }
}

// The SDK skips malformed JSON lines. Preserve valid bytes verbatim and
// supply the missing null-id parse error at the fixture boundary.
pub fn pipes() -> DuplexStream {
    let (client, wire) = io::duplex(8192);
    let (input, mut output) = io::split(wire);
    let (mut relay, sdk) = io::duplex(8192);
    tokio::spawn(async move {
        let running = bounded(Echo::default().serve(io::split(sdk)))
            .await
            .unwrap();
        bounded(running.waiting()).await.unwrap();
    });
    tokio::spawn(async move {
        let mut input = BufReader::new(input);
        let mut line = Vec::new();
        let mut buf = [0; 4096];
        let mut eof = false;
        use tokio::io::AsyncReadExt;
        loop {
            tokio::select! {
                read = bounded(input.read_until(b'\n', &mut line)), if !eof => {
                    if read.unwrap() == 0 {
                        eof = true;
                        bounded(relay.shutdown()).await.unwrap();
                    } else if serde_json::from_slice::<Value>(&line).is_err() {
                        let error = b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"Parse error\"}}\n";
                        bounded(output.write_all(error)).await.unwrap();
                    } else {
                        bounded(relay.write_all(&line)).await.unwrap();
                    }
                    line.clear();
                }
                read = bounded(relay.read(&mut buf)) => {
                    let n = read.unwrap();
                    if n == 0 { break; }
                    bounded(output.write_all(&buf[..n])).await.unwrap();
                }
            }
        }
    });
    client
}

pub async fn http(json: bool) -> String {
    let socket = bounded(TcpListener::bind("127.0.0.1:0")).await.unwrap();
    let addr = socket.local_addr().unwrap();
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts([addr.to_string()])
        .with_allowed_origins([format!("http://{addr}")])
        .with_legacy_session_mode(!json)
        .with_json_response(json);
    let service: StreamableHttpService<Echo, LocalSessionManager> =
        StreamableHttpService::new(|| Ok(Echo::default()), Default::default(), config);
    let router = Router::new()
        .route_service("/mcp", service)
        .layer(middleware::from_fn(|req: Request, next: Next| async move {
            if req
                .headers()
                .get("authorization")
                .is_none_or(|v| v != "Bearer fixture-only")
            {
                return Err(StatusCode::UNAUTHORIZED);
            }
            Ok::<Response, StatusCode>(next.run(req).await)
        }));
    tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
    format!("http://{addr}/mcp")
}

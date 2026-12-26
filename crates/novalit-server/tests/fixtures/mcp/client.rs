//! Wire oracle: no SDK types, serializers, constants or client transports.
use super::{REVISION, bounded, double};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};

const ACCEPT: &str = "application/json, text/event-stream";
struct Http {
    client: reqwest::Client,
    url: String,
    session: Option<String>,
    json: bool,
}

impl Http {
    fn post(&self, body: &str) -> reqwest::RequestBuilder {
        let mut req = self
            .client
            .post(&self.url)
            .bearer_auth("fixture-only")
            .header("content-type", "application/json")
            .body(body.to_owned());
        if let Some(id) = &self.session {
            req = req.header("Mcp-Session-Id", id);
        }
        req
    }

    async fn exchange(&mut self, body: &str, init: bool, notify: bool) -> Option<String> {
        let mut req = self.post(body).header("accept", ACCEPT);
        if !init {
            req = req.header("MCP-Protocol-Version", REVISION);
        }
        let res = req.send().await.unwrap();
        if notify {
            assert_eq!(res.status(), 202);
            assert!(res.bytes().await.unwrap().is_empty());
            return None;
        }
        assert_eq!(res.status(), 200, "{body}");
        if init && !self.json {
            let id = res.headers()["mcp-session-id"].to_str().unwrap();
            assert!(!id.is_empty() && id.bytes().all(|b| b.is_ascii_graphic()));
            self.session = Some(id.into());
        }
        let mime = res.headers()["content-type"].to_str().unwrap();
        if self.json {
            assert!(mime.starts_with("application/json"));
            return Some(res.text().await.unwrap());
        }
        assert!(mime.starts_with("text/event-stream"));
        let events = res.text().await.unwrap().replace("\r\n", "\n");
        assert!(events.ends_with("\n\n"));
        // Ignore SSE comments and the empty priming event.
        let frames: Vec<_> = events
            .split("\n\n")
            .flat_map(str::lines)
            .filter_map(|l| l.strip_prefix("data:"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        assert_eq!(frames.len(), 1, "{events}");
        Some(frames[0].into())
    }
}

enum Peer {
    Stdio(BufReader<DuplexStream>),
    Http(Http),
}

impl Peer {
    async fn exchange(&mut self, msg: &Value) -> Value {
        let body = msg.to_string();
        let notify = msg.get("id").is_none();
        let frame = bounded(async {
            match self {
                Self::Stdio(pipe) => {
                    pipe.write_all(format!("{body}\n").as_bytes())
                        .await
                        .unwrap();
                    if notify { None } else { Some(line(pipe).await) }
                }
                Self::Http(http) => {
                    http.exchange(
                        &body,
                        msg["method"] == "initialize" && http.session.is_none(),
                        notify,
                    )
                    .await
                }
            }
        })
        .await;
        if notify {
            return Value::Null;
        }
        response(&frame.unwrap(), &msg["id"])
    }
    async fn call(&mut self, id: u32, method: &str, params: Value) -> Value {
        self.exchange(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await
    }
    async fn init(&mut self, id: u32, version: &str) -> Value {
        self.call(id,"initialize",json!({"protocolVersion":version,"capabilities":{},"clientInfo":{"name":"wire","version":"1"}})).await
    }

    async fn suite(&mut self) {
        let init = self.init(1, REVISION).await;
        assert_eq!(init["result"]["protocolVersion"], REVISION, "{init}");
        for cap in ["tools", "resources"] {
            assert!(init["result"]["capabilities"][cap].is_object());
        }
        self.exchange(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        let tools = self.call(2, "tools/list", json!({})).await;
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], "echo");
        assert_eq!(
            tools[0]["inputSchema"],
            json!({"type":"object","properties":{"text":{"type":"string"}},"required":["text"],"additionalProperties":false})
        );
        let resources = self.call(3, "resources/list", json!({})).await;
        let resources = resources["result"]["resources"].as_array().unwrap();
        assert_eq!(resources.len(), 1);
        assert_eq!(resources[0]["uri"], "fixture://sample");
        assert_eq!(resources[0]["mimeType"], "text/plain");
        let read = self
            .call(4, "resources/read", json!({"uri":"fixture://sample"}))
            .await;
        assert_eq!(read["result"]["contents"][0]["text"], "sample");
        let args = json!({"text":"λ\n雪"});
        let echo = self
            .call(5, "tools/call", json!({"name":"echo","arguments":args}))
            .await;
        assert_eq!(echo["result"]["structuredContent"], args, "{echo}");
        assert_eq!(
            serde_json::from_str::<Value>(echo["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap(),
            args
        );
        error(self.call(6, "unknown/method", json!({})).await, -32601);
        error(
            self.call(
                7,
                "tools/call",
                json!({"name":"echo","arguments":{"text":3}}),
            )
            .await,
            -32602,
        );
        if !matches!(self, Self::Http(h) if h.json) {
            error(self.init(8, REVISION).await, -32600);
        }
        assert_eq!(self.call(9, "ping", json!({})).await["result"], json!({}));
    }
}

async fn line(pipe: &mut BufReader<DuplexStream>) -> String {
    let mut line = String::new();
    pipe.read_line(&mut line).await.unwrap();
    assert!(line.ends_with('\n') && !line.starts_with("Content-Length:"));
    line
}

fn response(frame: &str, id: &Value) -> Value {
    let msg: Value = serde_json::from_str(frame).expect("protocol-only output");
    assert_eq!(msg["jsonrpc"], "2.0");
    assert_eq!(msg.get("id"), Some(id));
    assert_ne!(msg.get("result").is_some(), msg.get("error").is_some());
    msg
}

fn error(msg: Value, code: i32) {
    assert_eq!(msg["error"]["code"], code, "{msg}");
    assert!(msg["error"]["message"].is_string());
}

pub async fn exercise() {
    let mut pipe = Peer::Stdio(BufReader::new(double::pipes()));
    error(pipe.call(0, "tools/list", json!({})).await, -32602);
    pipe.suite().await;
    if let Peer::Stdio(mut io) = pipe {
        bounded(io.write_all(b"{\n")).await.unwrap();
        error(
            response(&bounded(line(&mut io)).await, &Value::Null),
            -32700,
        );
        bounded(io.shutdown()).await.unwrap();
        let mut tail = String::new();
        assert_eq!(bounded(io.read_line(&mut tail)).await.unwrap(), 0);
    }
    let mut other = Peer::Stdio(BufReader::new(double::pipes()));
    assert_eq!(
        other.init(1, "2000-01-01").await["result"]["protocolVersion"],
        REVISION
    );
    for json in [false, true] {
        let http = Http {
            client: reqwest::Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(4))
                .build()
                .unwrap(),
            url: double::http(json).await,
            session: None,
            json,
        };
        if !json {
            let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
            for (request, status) in [
                (
                    http.post(body)
                        .header("accept", ACCEPT)
                        .header("origin", "https://foreign.invalid"),
                    403,
                ),
                (
                    http.post(body)
                        .header("accept", ACCEPT)
                        .header("host", "foreign.invalid"),
                    403,
                ),
                (http.client.post(&http.url), 401),
                (http.post(body).header("accept", "application/json"), 406),
                (
                    http.post(body)
                        .header("accept", ACCEPT)
                        .header("MCP-Protocol-Version", REVISION),
                    400,
                ),
            ] {
                assert_eq!(bounded(request.send()).await.unwrap().status(), status);
            }
        }
        let mut peer = Peer::Http(http);
        peer.suite().await;
        if let Peer::Http(http) = peer {
            let req = http
                .post(r#"{"jsonrpc":"2.0","id":10,"method":"ping"}"#)
                .header("accept", ACCEPT)
                .header("MCP-Protocol-Version", "invalid");
            assert_eq!(bounded(req.send()).await.unwrap().status(), 400);
        }
    }
}

#[path = "discovery.rs"]
pub(super) mod discovery;

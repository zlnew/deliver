//! REQ-DLV-018 / AC-DLV-018: HTTP boundary, including auth before replay.
use axum::{
    Json, Router,
    http::HeaderMap,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use deliver_core::types::ActorSource;
use deliver_server::{
    auth::ServerConfig,
    wire::{ApiCode, ApiError, StrictJson, boundary_router, success},
};
use deliver_store::{Audit, Store, StoreError};
use rusqlite::Connection;
use serde::Deserialize;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};

const TOKEN: &str = "test-token-0000";
const KEY: &str = "key-canary.A_:1-";
const BODY: &str = r#"{"item":{"name":"body-canary"}}"#;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    item: Item,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    name: String,
}

fn probes(store: Store, hits: Arc<AtomicUsize>) -> Router {
    let db = Arc::new(store);
    let mut app = Router::new()
        .route(
            "/api/v1/doctor",
            get(|| async { success(json!({}), Some("demo"), Some("next")) }),
        )
        .route(
            "/api/v1/json",
            post(|StrictJson(input): StrictJson<Input>| async move {
                success(json!(input.item.name), None, None)
            }),
        )
        .route(
            "/api/v1/write",
            post(
                move |headers: HeaderMap, StrictJson(input): StrictJson<Input>| {
                    let db = db.clone();
                    let hits = hits.clone();
                    async move {
                        hits.fetch_add(1, Ordering::SeqCst);
                        for header in [
                            "authorization",
                            "idempotency-key",
                            "cookie",
                            "proxy-authorization",
                        ] {
                            assert!(headers[header].is_sensitive());
                        }
                        let audit = Audit {
                            actor: "local",
                            source: ActorSource::Http,
                            key: Some(headers["idempotency-key"].to_str().unwrap()),
                        };
                        let result = db.create_project(audit, "demo", &input.item.name, None)?;
                        let mut response = Json(result.body).into_response();
                        if result.replayed {
                            response
                                .headers_mut()
                                .insert("x-idempotent-replay", "true".parse().unwrap());
                        }
                        Ok::<Response, ApiError>(response)
                    }
                },
            ),
        );
    for (path, error) in [
        ("invalid", StoreError::Validation.into()),
        ("confirm", StoreError::ConfirmRequired.into()),
        ("missing", StoreError::NotFound.into()),
        ("TakenByOther", StoreError::TakenByOther.into()),
        ("TimeIsUp", StoreError::TimeIsUp.into()),
        ("AnswerNotAllowed", StoreError::AnswerNotAllowed.into()),
        ("conflict", StoreError::Conflict.into()),
        ("archived", StoreError::Archived.into()),
        ("transition", StoreError::InvalidTransition.into()),
        ("hash", StoreError::ArtifactHashMismatch.into()),
        ("spec", ApiError::from(ApiCode::SpecNotApproved)),
        ("dependency", ApiCode::DependencyUnmet.into()),
        ("busy", StoreError::Busy.into()),
        (
            "sqlite",
            ApiError::from(StoreError::Sqlite(rusqlite::Error::InvalidColumnName(
                "sql-canary".into(),
            ))),
        ),
    ] {
        app = app.route(
            &format!("/api/v1/{path}"),
            get(move || async move { error }),
        );
    }
    app
}

fn counters(db: &Connection) -> (i64, i64, String, i64) {
    db.query_row("SELECT (SELECT count(*) FROM projects),count(*),max(id),(SELECT count(*) FROM idempotency_keys) FROM events",
        [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap()
}
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{net::TcpListener, time::timeout};

async fn check(request: RequestBuilder, status: u16) -> Value {
    checked(request, status, false).await
}

async fn checked(request: RequestBuilder, status: u16, replayed: bool) -> Value {
    let res = request.send().await.unwrap();
    assert_eq!(res.status().as_u16(), status);
    assert_eq!(res.headers()["content-type"], "application/json");
    assert!(
        !res.headers()
            .keys()
            .any(|k| k.as_str().starts_with("access-control-"))
    );
    assert_eq!(
        res.headers()
            .get("x-idempotent-replay")
            .map(|v| v.to_str().unwrap()),
        replayed.then_some("true")
    );
    res.json().await.unwrap()
}

async fn error(req: RequestBuilder, status: u16, code: &str) {
    let body = check(req, status).await;
    let message = body["error"]["message"].as_str().unwrap();
    assert!(!message.is_empty() && !message.contains("canary"));
    if status == 500 {
        assert_eq!(message, "Internal server error");
    }
    if status == 400 {
        assert_eq!(message, "Invalid request");
    }
    assert_eq!(
        body,
        json!({"ok":false,"error":{"code":code,"message":message}})
    );
}

async fn head_error(req: RequestBuilder, status: u16, code: &str) {
    let res = req.send().await.unwrap();
    assert_eq!(res.status().as_u16(), status);
    assert_eq!(res.headers()["content-type"], "application/json");
    let bytes = res.bytes().await.unwrap();
    if !bytes.is_empty() {
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["ok"], false);
        assert_eq!(body["error"]["code"], code);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn ac_dlv_018_boundary() {
    timeout(Duration::from_secs(60), boundary()).await.unwrap();
}

struct Capture(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Capture {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().write(bytes)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

async fn boundary() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://{addr}/api/v1");
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    for token in [None, Some(String::new()), Some(" ".into())] {
        assert!(ServerConfig::new("0.0.0.0:7420".parse().unwrap(), token).is_err());
    }
    assert!(ServerConfig::new("0.0.0.0:7420".parse().unwrap(), Some(TOKEN.into())).is_ok());
    assert!(ServerConfig::new("[::1]:7420".parse().unwrap(), None).is_ok());
    assert!(ServerConfig::new(addr, None).is_ok());
    assert_eq!(ServerConfig::default().bind().to_string(), "127.0.0.1:7420");
    let config = ServerConfig::new(addr, Some(TOKEN.into())).unwrap();
    assert!(!format!("{config:?}").contains(TOKEN));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("probe.db");
    let db = Store::open(&path).unwrap();
    let reader = Connection::open(&path).unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let router = boundary_router(config, probes(db, hits.clone()));
    let output = Arc::new(Mutex::new(Vec::<u8>::new()));
    let subscriber = tracing_subscriber::fmt()
        .without_time()
        .with_ansi(false)
        .with_writer({
            let output = output.clone();
            move || Capture(output.clone())
        })
        .finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    assert_eq!(
        check(client.get(format!("{base}/health")), 200).await,
        json!({"ok":true,"data":{"ok":true},"meta":{"project":null,"next_cursor":null}})
    );
    let doctor = || client.get(format!("{base}/doctor"));
    let authorized = || doctor().bearer_auth(TOKEN);
    let expected = json!({"ok":true,"data":{},"meta":{"project":"demo","next_cursor":"next"}});
    assert_eq!(check(authorized(), 200).await, expected);
    assert_eq!(
        check(authorized().header("origin", format!("http://{addr}")), 200).await,
        expected
    );
    assert_eq!(
        check(authorized().header("origin", format!("HTTP://{addr}")), 200).await,
        expected
    );
    error(
        authorized().header("origin", format!("https://{addr}")),
        403,
        "UNAUTHORIZED",
    )
    .await;
    for host in [
        format!("localhost:{}", addr.port()),
        format!("[::1]:{}", addr.port()),
    ] {
        assert_eq!(
            check(authorized().header("host", host), 200).await,
            expected
        );
    }
    assert_eq!(
        check(
            authorized().header("host", format!("LOCALHOST:{}", addr.port())),
            200
        )
        .await,
        expected
    );
    error(
        authorized()
            .header("origin", format!("http://{addr}"))
            .header("origin", format!("http://{addr}")),
        403,
        "UNAUTHORIZED",
    )
    .await;
    error(authorized().header("origin", ""), 403, "UNAUTHORIZED").await;
    for req in [
        doctor().header("host", "evil.example"),
        doctor().header("origin", "https://evil.example"),
        doctor().header("origin", "null"),
        authorized().header("origin", "http://evil.example"),
        authorized().header("host", "evil.example"),
        authorized().header("origin", format!("http://localhost:{}", addr.port())),
        authorized().header("origin", format!("http://{addr}/foreign")),
        client
            .get(format!("{base}/health"))
            .header("host", "evil.example"),
    ] {
        error(req, 403, "UNAUTHORIZED").await;
    }
    for req in [
        doctor(),
        doctor().bearer_auth("bad-token"),
        doctor().header("authorization", "Basic test"),
        doctor().header("authorization", "Bearer "),
        client.get(format!("{base}/doctor?token={TOKEN}")),
        client.post(format!("{base}/health")),
        client.get(format!("{base}/health/")),
        client.get(format!("{base}/health/x")),
        client.get(format!("{base}/health?x")),
        doctor().header("idempotency-key", "bad key"),
        authorized().header("authorization", "Bearer other"),
    ] {
        error(req, 401, "UNAUTHORIZED").await;
    }
    for req in [
        client
            .request(reqwest::Method::OPTIONS, format!("{base}/doctor"))
            .bearer_auth(TOKEN)
            .header("origin", format!("http://{addr}"))
            .header("access-control-request-method", "GET"),
        client.post(format!("{base}/doctor")).bearer_auth(TOKEN),
        client.get(format!("{base}/unknown")).bearer_auth(TOKEN),
    ] {
        error(req, 404, "NOT_FOUND").await;
    }
    for (path, status, code) in [
        ("invalid", 400, "VALIDATION_ERROR"),
        ("confirm", 403, "CONFIRM_REQUIRED"),
        ("missing", 404, "NOT_FOUND"),
        ("TakenByOther", 409, "TAKEN_BY_OTHER"),
        ("TimeIsUp", 409, "TIME_IS_UP"),
        ("AnswerNotAllowed", 409, "ANSWER_NOT_ALLOWED"),
        ("conflict", 409, "CONFLICT"),
        ("archived", 409, "CONFLICT"),
        ("transition", 409, "INVALID_TRANSITION"),
        ("hash", 409, "ARTIFACT_HASH_MISMATCH"),
        ("spec", 422, "SPEC_NOT_APPROVED"),
        ("dependency", 422, "DEPENDENCY_UNMET"),
        ("sqlite", 500, "INTERNAL_ERROR"),
        ("busy", 500, "INTERNAL_ERROR"),
    ] {
        error(
            client.get(format!("{base}/{path}")).bearer_auth(TOKEN),
            status,
            code,
        )
        .await;
    }
    let post = || client.post(format!("{base}/json")).bearer_auth(TOKEN);
    let json_post = || post().header("content-type", "application/json");
    assert_eq!(
        check(
            post()
                .header("content-type", "application/json; charset=utf-8")
                .body(BODY),
            200
        )
        .await["data"],
        "body-canary"
    );
    for bad in [
        r#"{"item":{"name":"canary"},"item":{"name":"x"}}"#,
        r#"{"item":{"name":"canary","name":"x"}}"#,
        r#"{"item":{"name":"canary","extra":0}}"#,
        r#"{"item":{"name":"canary"},"idempotency_key":"bad"}"#,
        r#"{"item":{"name":["canary"]}}"#,
        r#"{"item":"canary"#,
        "",
    ] {
        error(json_post().body(bad), 400, "VALIDATION_ERROR").await;
    }
    for req in [
        post().body(BODY),
        post().header("content-type", "text/plain").body(BODY),
        json_post().body(format!("{BODY}{}", " ".repeat(1048576))),
        json_post().body([BODY.as_bytes(), &[255]].concat()),
        json_post().body(format!("{BODY} trailing")),
    ] {
        error(req, 400, "VALIDATION_ERROR").await;
    }

    let write = || {
        client
            .post(format!("{base}/write?secret=query-canary"))
            .header("content-type", "application/json")
            .header("cookie", "cookie-canary")
            .header("proxy-authorization", "proxy-canary")
            .header("idempotency-key", KEY)
            .body(BODY)
    };
    let first = check(write().bearer_auth(TOKEN), 200).await;
    assert_eq!(first["ok"], true);
    let before = counters(&reader);
    assert_eq!((before.0, before.1, before.3), (1, 1, 1));
    assert_eq!(checked(write().bearer_auth(TOKEN), 200, true).await, first);
    error(write(), 401, "UNAUTHORIZED").await;
    error(write().bearer_auth("wrong"), 401, "UNAUTHORIZED").await;
    for key in ["", "bad key", "bad/key", &"a".repeat(129)] {
        error(
            authorized().header("idempotency-key", key),
            400,
            "VALIDATION_ERROR",
        )
        .await;
    }
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    error(
        write()
            .body(BODY.replace("body-canary", "other"))
            .bearer_auth(TOKEN),
        409,
        "IDEMPOTENCY_CONFLICT",
    )
    .await;
    assert_eq!(counters(&reader), before);
    error(
        client
            .request(
                reqwest::Method::from_bytes(b"method-canary").unwrap(),
                format!("{base}/doctor"),
            )
            .bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    // HEAD is not a listed method on any route (r1): unauthenticated HEAD
    // still gets the guard's 401; authenticated HEAD gets the 404 envelope.
    head_error(client.head(format!("{base}/doctor")), 401, "UNAUTHORIZED").await;
    head_error(client.head(format!("{base}/health")), 401, "UNAUTHORIZED").await;
    head_error(
        client.head(format!("{base}/health")).bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    head_error(
        client.head(format!("{base}/doctor")).bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    server.abort();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let config = ServerConfig::new(addr, None)
        .unwrap()
        .with_authority("trusted.example:7420".parse().unwrap());
    let app = Router::new().route(
        "/api/v1/probe",
        get(|| async { success(json!({}), None, None) }),
    );
    let router = boundary_router(config, app);
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let probe = || client.get(format!("http://{addr}/api/v1/probe"));
    assert_eq!(check(probe(), 200).await["ok"], true);
    assert_eq!(
        check(probe().header("host", "trusted.example:7420"), 200).await["ok"],
        true
    );
    error(probe().header("host", "evil.example"), 403, "UNAUTHORIZED").await;
    error(probe().header("origin", "null"), 403, "UNAUTHORIZED").await;
    server.abort();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let trusted_addr = listener.local_addr().unwrap();
    let trusted_authority = format!("trusted.example:{}", trusted_addr.port());
    let config = ServerConfig::new(trusted_addr, Some(TOKEN.into()))
        .unwrap()
        .with_authority(trusted_authority.parse().unwrap());
    let app = Router::new().route(
        "/api/v1/probe",
        get(|| async { success(json!({}), None, None) }),
    );
    let router = boundary_router(config, app);
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let trusted_probe = || {
        client
            .get(format!("http://{trusted_addr}/api/v1/probe"))
            .bearer_auth(TOKEN)
    };
    assert_eq!(
        check(
            trusted_probe()
                .header("host", &trusted_authority)
                .header("origin", format!("https://{trusted_authority}")),
            200,
        )
        .await["ok"],
        true
    );
    error(
        trusted_probe()
            .header("host", &trusted_authority)
            .header("origin", format!("http://{trusted_authority}")),
        403,
        "UNAUTHORIZED",
    )
    .await;
    assert_eq!(
        check(
            trusted_probe().header("host", &trusted_authority).header(
                "origin",
                format!("HTTPS://TRUSTED.example:{}", trusted_addr.port()),
            ),
            200,
        )
        .await["ok"],
        true
    );
    assert_eq!(
        check(
            trusted_probe()
                .header("host", format!("TRUSTED.EXAMPLE:{}", trusted_addr.port()))
                .header(
                    "origin",
                    format!("https://TRUSTED.EXAMPLE:{}", trusted_addr.port()),
                ),
            200,
        )
        .await["ok"],
        true
    );
    error(
        trusted_probe()
            .header("host", format!("TRUSTED.EXAMPLE:{}", trusted_addr.port()))
            .header(
                "origin",
                format!("http://TRUSTED.EXAMPLE:{}", trusted_addr.port()),
            ),
        403,
        "UNAUTHORIZED",
    )
    .await;
    assert_eq!(
        check(
            trusted_probe().header("host", format!("Trusted.Example:{}", trusted_addr.port())),
            200,
        )
        .await["ok"],
        true
    );
    assert_eq!(
        check(
            trusted_probe().header("origin", format!("http://{trusted_addr}")),
            200,
        )
        .await["ok"],
        true
    );
    error(
        trusted_probe().header("origin", format!("https://{trusted_addr}")),
        403,
        "UNAUTHORIZED",
    )
    .await;
    error(
        trusted_probe().header("origin", "https://evil.example"),
        403,
        "UNAUTHORIZED",
    )
    .await;
    server.abort();
    let log = String::from_utf8(output.lock().unwrap().clone()).unwrap();
    for secret in [
        TOKEN,
        KEY,
        "query-canary",
        "body-canary",
        "cookie-canary",
        "proxy-canary",
        "sql-canary",
        "method-canary",
    ] {
        assert!(!log.contains(secret), "{secret}");
    }
    assert!(log.lines().any(|line| line.contains("POST")
        && line.contains("/api/v1/write")
        && line.contains("200")));
}

// ---------------------------------------------------------------------------
// AC-DLV-019: REST route corpus over a real listener.
// The route cases share the helpers below.
// ---------------------------------------------------------------------------
use deliver_server::routes::{AppState, api_router};
use std::collections::BTreeSet as CorpusBTreeSet;

fn corpus_subset(expected: &Value, actual: &Value, at: &str) {
    match expected {
        Value::Object(fields) => {
            let actual = actual
                .as_object()
                .unwrap_or_else(|| panic!("{at}: not an object"));
            for (key, want) in fields {
                let got = actual
                    .get(key)
                    .unwrap_or_else(|| panic!("{at}.{key}: missing"));
                corpus_subset(want, got, &format!("{at}.{key}"));
            }
        }
        Value::Array(items) => {
            let actual = actual
                .as_array()
                .unwrap_or_else(|| panic!("{at}: not an array"));
            assert_eq!(actual.len(), items.len(), "{at}: array length");
            for (i, want) in items.iter().enumerate() {
                corpus_subset(want, &actual[i], &format!("{at}[{i}]"));
            }
        }
        _ => assert_eq!(actual, expected, "{at}"),
    }
}

struct Row {
    method: &'static str,
    path: String,
    body: Option<String>,
    auth: bool,
    ctype: Option<&'static str>,
    headers: Vec<(&'static str, String)>,
    status: u16,
    code: Option<&'static str>,
    data: Option<Value>,
}

fn row(method: &'static str, path: &str, status: u16) -> Row {
    Row {
        method,
        path: path.to_owned(),
        body: None,
        auth: true,
        ctype: None,
        headers: Vec::new(),
        status,
        code: None,
        data: None,
    }
}

impl Row {
    fn body(mut self, value: Value) -> Self {
        self.body = Some(value.to_string());
        self
    }
    fn raw(mut self, value: &str) -> Self {
        self.body = Some(value.to_owned());
        self
    }
    fn code(mut self, code: &'static str) -> Self {
        self.code = Some(code);
        self
    }
    fn data(mut self, value: Value) -> Self {
        self.data = Some(value);
        self
    }
    fn hdr(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.to_owned()));
        self
    }
    fn no_auth(mut self) -> Self {
        self.auth = false;
        self
    }
    fn ctype(mut self, value: &'static str) -> Self {
        self.ctype = Some(value);
        self
    }
}

async fn corpus_run(client: &Client, base: &str, rows: Vec<Row>) -> Vec<Value> {
    let mut bodies = Vec::new();
    for r in rows {
        let method = reqwest::Method::from_bytes(r.method.as_bytes()).unwrap();
        let mut req = client.request(method, format!("{base}{}", r.path));
        if r.auth {
            req = req.bearer_auth(TOKEN);
        }
        if let Some(body) = &r.body {
            req = req
                .header("content-type", r.ctype.unwrap_or("application/json"))
                .body(body.clone());
        } else if let Some(ctype) = r.ctype {
            req = req.header("content-type", ctype);
        }
        for (name, value) in &r.headers {
            req = req.header(*name, value.clone());
        }
        let res = req.send().await.unwrap();
        assert_eq!(
            res.status().as_u16(),
            r.status,
            "{} {} (expected data {:?})",
            r.method,
            r.path,
            r.data
        );
        assert_eq!(res.headers()["content-type"], "application/json");
        let body: Value = res.json().await.unwrap();
        if let Some(code) = r.code {
            assert_eq!(body["ok"], false, "{} {}", r.method, r.path);
            assert_eq!(body["error"]["code"], code, "{} {}", r.method, r.path);
        } else {
            assert_eq!(body["ok"], true, "{} {}", r.method, r.path);
            // Pin `meta` on every success: project-scoped routes carry the
            // slug from the path, global routes (`/doctor`, `/projects`
            // list/create) carry null; details and writes carry no cursor.
            let path_only = r.path.split('?').next().unwrap_or(&r.path);
            let segments: Vec<&str> = path_only.trim_start_matches('/').split('/').collect();
            let expected_project: Value = if segments.len() >= 2 && segments[0] == "projects" {
                json!(segments[1])
            } else {
                Value::Null
            };
            assert_eq!(
                body["meta"]["project"], expected_project,
                "{} {} meta.project",
                r.method, r.path
            );
            let is_list = r.method == "GET"
                && (segments.as_slice() == ["projects"]
                    || (segments.len() == 3
                        && matches!(
                            segments[2],
                            "refs"
                                | "specs"
                                | "tasks"
                                | "attention"
                                | "grants"
                                | "events"
                                | "webhooks"
                        ))
                    || (segments.len() == 4
                        && segments[2] == "webhooks"
                        && segments[3] == "outbox")
                    || (segments.len() == 5 && segments[4] == "attestations"));
            if !is_list {
                assert_eq!(
                    body["meta"]["next_cursor"],
                    Value::Null,
                    "{} {} meta.next_cursor",
                    r.method,
                    r.path
                );
            }
            if let Some(want) = &r.data {
                corpus_subset(want, &body["data"], &format!("{} {}", r.method, r.path));
            }
        }
        bodies.push(body);
    }
    bodies
}

fn corpus_req(
    client: &Client,
    base: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> RequestBuilder {
    let mut req = client
        .request(method, format!("{base}{path}"))
        .bearer_auth(TOKEN);
    if let Some(value) = body {
        req = req
            .header("content-type", "application/json")
            .body(value.to_string());
    }
    req
}

async fn corpus_call(
    client: &Client,
    base: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> (u16, reqwest::header::HeaderMap, Value) {
    let res = corpus_req(client, base, method, path, body)
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    let headers = res.headers().clone();
    let value: Value = res.json().await.unwrap();
    (status, headers, value)
}

async fn corpus_spawn(
    store: Arc<Store>,
    token: Option<&str>,
) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let config = ServerConfig::new(addr, token.map(str::to_owned)).unwrap();
    let router = boundary_router(config, api_router(AppState::new(store)));
    let handle = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    (format!("http://{addr}/api/v1"), handle)
}

#[tokio::test(flavor = "current_thread")]
async fn ac_dlv_019_route_corpus() {
    timeout(Duration::from_secs(60), corpus_phases())
        .await
        .unwrap();
}

#[path = "rest/parity.rs"]
mod parity;

async fn corpus_phases() {
    // Pin the shared request-trace callsite interest to enabled with a sink
    // subscriber: without it, this test's requests can cache the callsite
    // as disabled before the boundary test installs its capture subscriber
    // on its own thread.
    let _corpus_log_guard = tracing::subscriber::set_default(
        tracing_subscriber::fmt::Subscriber::builder()
            .with_writer(std::io::sink)
            .with_max_level(tracing::Level::INFO)
            .finish(),
    );
    parity::run().await;
    const A64: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B64: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const C64: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const D64: &str = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const E64: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("corpus.db");
    let store = Arc::new(Store::open(&path).unwrap());
    let reader = Connection::open(&path).unwrap();
    let (base, server) = corpus_spawn(store.clone(), Some(TOKEN)).await;

    // -- System, projects, refs (§3.1-3.3) -----------------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("GET", "/doctor", 401).no_auth().code("UNAUTHORIZED"),
            row("POST", "/projects", 401)
                .no_auth()
                .body(json!({"slug":"demo","name":"Demo"}))
                .code("UNAUTHORIZED"),
            row("GET", "/doctor", 200).data(json!({
                "quick_check":"ok","grant_chain_ok":true,
                "outbox":{"PENDING":0,"DELIVERING":0,"SENT":0,"DEAD":0},
                "wal":{"journal_mode":"wal"}
            })),
            row("GET", "/projects", 200).data(json!({"projects":[]})),
            row("GET", "/projects/Bad", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects", 400)
                .body(json!({"slug":"Bad","name":"x"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects", 400)
                .body(json!({"slug":"demo"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects", 400)
                .body(json!({"slug":"demo","name":"Demo","extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects", 400)
                .ctype("text/plain")
                .body(json!({"slug":"demo","name":"Demo"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects", 200)
                .hdr("idempotency-key", "proj-create-1")
                .body(json!({"slug":"demo","name":"Demo Project","description":"first"}))
                .data(json!({"slug":"demo","name":"Demo Project","description":"first",
                             "stats":{"open_attention":0}})),
            row("POST", "/projects", 409)
                .body(json!({"slug":"demo","name":"Again"}))
                .code("CONFLICT"),
            row("GET", "/projects/demo", 200).data(json!({
                "slug":"demo","name":"Demo Project","description":"first",
                "stats":{"open_attention":0}
            })),
            row("POST", "/projects", 200)
                .body(json!({"slug":"proj-b","name":"Project B"}))
                .data(json!({"slug":"proj-b","name":"Project B"})),
            row("POST", "/projects", 200)
                .body(json!({"slug":"proj-c","name":"Project C"}))
                .data(json!({"slug":"proj-c","name":"Project C"})),
            row("POST", "/projects", 200)
                .body(json!({"slug":"proj-d","name":"Project D"}))
                .data(json!({"slug":"proj-d","name":"Project D"})),
            row("POST", "/projects", 200)
                .body(json!({"slug":"proj-e","name":"Project E"}))
                .data(json!({"slug":"proj-e","name":"Project E"})),
            row("GET", "/projects?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?limit=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?limit=1", 200),
            row("GET", "/projects?limit=200", 200),
            row("GET", "/projects?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-e/archive", 403)
                .body(json!({}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-e/archive", 403)
                .body(json!({"confirm":false}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-e/archive", 400)
                .body(json!({"confirm":"yes"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-e/archive", 400)
                .body(json!({"confirm":true,"extra":1}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs", 200).data(json!({"refs":[]})),
            row("GET", "/projects/demo/refs/REF-001", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/refs/REF-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs/ref-001", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/Bad/refs", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/refs", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/refs", 400)
                .body(json!({"title":"t","version":"v"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/refs", 400)
                .body(json!({"title":"t","version":"v","sha256":A64,"extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/refs", 400)
                .body(json!({"title":"t","version":"v","sha256":"xyz"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/refs", 400)
                .hdr("x-deliver-source", "bogus")
                .body(json!({"title":"t","version":"v","sha256":A64}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/refs", 200)
                .body(json!({"title":"Alpha Ref","version":"1.0","sha256":A64,
                             "uri":"https://example.invalid/a","text_excerpt":"alpha needle"}))
                .data(json!({"ref_key":"REF-001","title":"Alpha Ref","version":"1.0",
                             "sha256":A64,"created":true})),
            row("POST", "/projects/demo/refs", 200)
                .body(json!({"title":"Renamed","version":"9","sha256":A64}))
                .data(json!({"ref_key":"REF-001","title":"Alpha Ref","created":false})),
            row("POST", "/projects/demo/refs", 200)
                .body(json!({"title":"Ref Two","version":"2","sha256":B64}))
                .data(json!({"ref_key":"REF-002","title":"Ref Two","created":true})),
            row("POST", "/projects/demo/refs", 200)
                .body(json!({"title":"Ref Three","version":"3","sha256":C64}))
                .data(json!({"ref_key":"REF-003","title":"Ref Three","created":true})),
            row("POST", "/projects/demo/refs", 200)
                .body(json!({"title":"Ref Four","version":"4","sha256":D64}))
                .data(json!({"ref_key":"REF-004","title":"Ref Four","created":true})),
            row("POST", "/projects/demo/refs", 200)
                .body(json!({"title":"Ref Five","version":"5","sha256":E64}))
                .data(json!({"ref_key":"REF-005","title":"Ref Five","created":true})),
            row("POST", "/projects/demo/refs", 200)
                .hdr("x-deliver-actor", "alice")
                .hdr("x-deliver-source", "cli")
                .body(json!({"title":"Ref Six","version":"6","sha256":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"}))
                .data(json!({"ref_key":"REF-006","title":"Ref Six","created":true})),
            row("GET", "/projects/demo/refs/REF-002", 200)
                .data(json!({"ref_key":"REF-002","title":"Ref Two","text_excerpt":null})),
            row("GET", "/projects/demo/refs?q=alpha", 200)
                .data(json!({"refs":[{"ref_key":"REF-001","title":"Alpha Ref"}]})),
            row("GET", "/projects/demo/refs?q=nomatch", 200).data(json!({"refs":[]})),
        ],
    )
    .await;

    // -- Specs, requirements, criteria (§3.4) --------------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("GET", "/projects/demo/specs", 200).data(json!({"specs":[]})),
            row("GET", "/projects/demo/specs/SPEC-001", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/specs/SPEC-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs?status=BOGUS", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/specs", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/specs", 400)
                .body(json!({"title":"Billing Spec"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs", 400)
                .body(json!({"title":"Billing Spec","content":"Spec body one","extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs", 200)
                .hdr("idempotency-key", "spec-create-1")
                .body(json!({"title":"Billing Spec","content":"Spec body one"}))
                .data(json!({"spec_key":"SPEC-001","rev":1,"status":"DRAFT"})),
            row("POST", "/projects/demo/specs", 200)
                .body(json!({"title":"Second Spec","content":"Spec body two"}))
                .data(json!({"spec_key":"SPEC-002","rev":1,"status":"DRAFT"})),
            row("GET", "/projects/demo/specs/SPEC-001", 200).data(json!({
                "spec_key":"SPEC-001","title":"Billing Spec","rev":1,"status":"DRAFT",
                "content":"Spec body one","reqs":[]
            })),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 400)
                .body(json!({"body":"Charge the card"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card","extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/abc/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/99/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-001","REF-001"]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/99/reqs", 404)
                .body(json!({"title":"Charge req","body":"Charge the card"}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 404)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-999"]}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-01"]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":[]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-001","REF-001"]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 200)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-001"]}))
                .data(json!({"req_key":"REQ-001","spec_key":"SPEC-001","rev":1})),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 200)
                .body(json!({"title":"Refund req","body":"Refund the card"}))
                .data(json!({"req_key":"REQ-002","spec_key":"SPEC-001","rev":1})),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 400)
                .body(json!({"criteria":[{"kind":"SPEC","description":"Charge succeeds"}]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x","bogus":1}]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-01/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("VALIDATION_ERROR"),
            // Route-layer array validation precedes store lookup: on a
            // nonexistent requirement these are 400, not 404.
            row("PUT", "/projects/demo/reqs/REQ-999/criteria", 400)
                .body(json!({"mode":"append","criteria":[]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-999/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"ac_key":"AC-001","kind":"SPEC","description":"x"},{"ac_key":"AC-001","kind":"SPEC","description":"y"}]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-999/criteria", 404)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("NOT_FOUND"),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 400)
                .body(json!({"mode":"append","criteria":[]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 400)
                .body(json!({"mode":"replace","criteria":[]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"ac_key":"AC-001","kind":"SPEC","description":"x"},{"ac_key":"AC-001","kind":"SPEC","description":"y"}]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 400)
                .body(json!({"mode":"replace","criteria":[{"ac_key":"AC-001","kind":"SPEC","description":"x"},{"ac_key":"AC-001","kind":"SPEC","description":"y"}]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-001/criteria", 200)
                .hdr("idempotency-key", "crit-1")
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"Charge succeeds"}]}))
                .data(json!({"ac_keys":["AC-001"]})),
            // Same key and body under a different path parameter of the same
            // route template must conflict: the digest binds path parameters.
            row("PUT", "/projects/demo/reqs/REQ-002/criteria", 409)
                .hdr("idempotency-key", "crit-1")
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"Charge succeeds"}]}))
                .code("IDEMPOTENCY_CONFLICT"),
            row("PUT", "/projects/demo/reqs/REQ-002/criteria", 200)
                .body(json!({"mode":"append","criteria":[{"kind":"DETERMINISTIC","description":"Refund runs"}]}))
                .data(json!({"ac_keys":["AC-002"]})),
            row("GET", "/projects/demo/specs/SPEC-001", 200).data(json!({
                "spec_key":"SPEC-001","status":"DRAFT",
                "reqs":[
                    {"req_key":"REQ-001","title":"Charge req",
                     "refs":[{"ref_key":"REF-001"}],
                     "criteria":[{"ac_key":"AC-001","kind":"SPEC","description":"Charge succeeds"}]},
                    {"req_key":"REQ-002","title":"Refund req",
                     "criteria":[{"ac_key":"AC-002","kind":"DETERMINISTIC","description":"Refund runs"}]}
                ]
            })),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/approve", 403)
                .body(json!({}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/approve", 403)
                .body(json!({"confirm":false}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/approve", 400)
                .body(json!({"confirm":true,"note":123}))
                .code("VALIDATION_ERROR"),
            row("GET","/projects/demo/specs/SPEC-001/revisions/1/impact",200)
                .data(json!({"spec_key":"SPEC-001","rev":1,"affected_tasks":[]})),
            row("GET","/projects/demo/specs/SPEC-001/revisions/0/impact",400).code("VALIDATION_ERROR"),
            row("GET","/projects/demo/specs/SPEC-001/revisions/3/impact",404).code("NOT_FOUND"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/approve", 200)
                .hdr("idempotency-key", "approve-1")
                .body(json!({"confirm":true,"note":"approved"}))
                .data(json!({"spec_key":"SPEC-001","rev":1,"status":"APPROVED","drifted_tasks":[]})),
            row("GET","/projects/demo/specs/SPEC-001/revisions/1/impact",409).code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/approve", 409)
                .body(json!({"confirm":true}))
                .code("INVALID_TRANSITION"),
            // Bad slug on approve: route validation is the only guard (the
            // store would otherwise answer NOT_FOUND).
            row("POST", "/projects/Bad/specs/SPEC-001/revisions/1/approve", 400)
                .body(json!({"confirm":true}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs?status=APPROVED", 200)
                .data(json!({"specs":[{"spec_key":"SPEC-001","status":"APPROVED","rev":1}]})),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 409)
                .body(json!({"title":"Late req","body":"Too late"}))
                .code("INVALID_TRANSITION"),
            row("DELETE", "/projects/demo/specs/SPEC-001/revisions/1/reqs/REQ-001", 403)
                .body(json!({}))
                .code("CONFIRM_REQUIRED"),
            row("DELETE", "/projects/demo/specs/SPEC-001/revisions/1/reqs/REQ-001", 409)
                .body(json!({"confirm":true}))
                .code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions", 200)
                .body(json!({"content":"Spec body one revised"}))
                .data(json!({"spec_key":"SPEC-001","rev":2,"status":"DRAFT"})),
            row("GET", "/projects/demo/specs/SPEC-001?rev=1", 200).data(json!({
                "spec_key":"SPEC-001","rev":1,"status":"APPROVED","content":"Spec body one",
                "revisions":[{"rev":1,"status":"APPROVED"},{"rev":2,"status":"DRAFT","approved_at":null}]
            })),
            row("GET", "/projects/demo/specs/SPEC-001?rev=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs/SPEC-001?rev=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs/SPEC-001?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions", 400)
                .body(json!({"content":"x","extra":1}))
                .code("VALIDATION_ERROR"),
        ],
    )
    .await;

    // Draft rev 2 copied REQ-001/REQ-002 as REQ-003/REQ-004; delete REQ-003.
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-003",
                403,
            )
            .body(json!({}))
            .code("CONFIRM_REQUIRED"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-003",
                200,
            )
            .body(json!({"confirm":true}))
            .data(json!({"spec_key":"SPEC-001","rev":2,"removed_req_key":"REQ-003"})),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-003",
                404,
            )
            .body(json!({"confirm":true}))
            .code("NOT_FOUND"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-01",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
        ],
    )
    .await;

    // -- Pagination: exclusive, disjoint, ascending, cursor binding ---------
    let (status, _, all_projects) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let all_ids: Vec<&str> = all_projects["data"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert_eq!(all_ids.len(), 5);
    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let path = match &cursor {
            Some(c) => format!("/projects?limit=2&cursor={c}"),
            None => "/projects?limit=2".to_owned(),
        };
        let (status, _, page) =
            corpus_call(&client, &base, reqwest::Method::GET, &path, None).await;
        assert_eq!(status, 200, "{path}");
        pages += 1;
        for p in page["data"]["projects"].as_array().unwrap() {
            seen.push(p["id"].as_str().unwrap().to_owned());
        }
        match page["meta"]["next_cursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => break,
        }
        assert!(pages < 10, "paging must terminate");
    }
    assert_eq!(pages, 3);
    assert_eq!(seen, all_ids);
    let unique: CorpusBTreeSet<&str> = seen.iter().map(String::as_str).collect();
    assert_eq!(unique.len(), seen.len(), "pages are disjoint");
    let mut sorted = seen.clone();
    sorted.sort();
    assert_eq!(seen, sorted, "ascending by id");

    let (status, _, refs_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/refs?limit=2",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let refs_cursor = refs_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    corpus_run(
        &client,
        &base,
        vec![
            // A refs cursor reused on the projects route: wrong binding.
            row(
                "GET",
                &format!("/projects?limit=2&cursor={refs_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            // A refs cursor reused under a different q filter: wrong binding.
            row(
                "GET",
                &format!("/projects/demo/refs?q=alpha&limit=2&cursor={refs_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs?limit=abc", 400).code("VALIDATION_ERROR"),
        ],
    )
    .await;

    // Specs paging (2 specs, page size 1) and a status-filter binding check.
    let (status, _, specs_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/specs?limit=1",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let specs_cursor = specs_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "GET",
                &format!("/projects/demo/specs?status=DRAFT&limit=1&cursor={specs_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            row(
                "GET",
                &format!("/projects?limit=1&cursor={specs_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
        ],
    )
    .await;
    let (status, _, specs_page2) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        &format!("/projects/demo/specs?limit=1&cursor={specs_cursor}"),
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(specs_page2["data"]["specs"].as_array().unwrap().len(), 1);
    assert_eq!(specs_page2["meta"]["next_cursor"], Value::Null);

    // -- Idempotent replay: identical body, no replay header first time ------
    let replay_body = json!({"slug":"replay-proj","name":"Replay Project"});
    let req = corpus_req(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects",
        Some(&replay_body),
    )
    .header("idempotency-key", "replay-1");
    let first = req.send().await.unwrap();
    assert_eq!(first.status().as_u16(), 200);
    assert!(first.headers().get("x-idempotent-replay").is_none());
    let first_body: Value = first.json().await.unwrap();
    assert_eq!(first_body["data"]["slug"], "replay-proj");
    let before = counters(&reader);
    let req = corpus_req(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects",
        Some(&replay_body),
    )
    .header("idempotency-key", "replay-1");
    let replayed = req.send().await.unwrap();
    assert_eq!(replayed.status().as_u16(), 200);
    assert_eq!(
        replayed.headers()["x-idempotent-replay"],
        "true",
        "replay must carry the replay header"
    );
    let replayed_body: Value = replayed.json().await.unwrap();
    assert_eq!(replayed_body, first_body);
    assert_eq!(counters(&reader), before, "replay has no new effects");
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects", 409)
                .hdr("idempotency-key", "replay-1")
                .body(json!({"slug":"replay-proj","name":"Changed"}))
                .code("IDEMPOTENCY_CONFLICT"),
        ],
    )
    .await;
    assert_eq!(counters(&reader), before, "conflict has no new effects");

    // -- HTTP reads equal direct store reads (underlying data) ----------------
    let (status, _, http_project) =
        corpus_call(&client, &base, reqwest::Method::GET, "/projects/demo", None).await;
    assert_eq!(status, 200);
    assert_eq!(http_project["data"], store.show_project("demo").unwrap());
    assert_eq!(http_project["meta"]["project"], "demo");
    assert_eq!(http_project["meta"]["next_cursor"], Value::Null);
    let (status, _, http_ref) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/refs/REF-001",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_ref["data"], store.show_ref("demo", "REF-001").unwrap());
    let (status, _, http_spec) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/specs/SPEC-001",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        http_spec["data"],
        store.show_spec("demo", "SPEC-001", None).unwrap()
    );
    let (status, _, http_spec1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/specs/SPEC-001?rev=1",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        http_spec1["data"],
        store.show_spec("demo", "SPEC-001", Some(1)).unwrap()
    );
    let direct_specs = store.list_specs("demo", None, Some(200), None).unwrap();
    let (status, _, http_specs) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/specs?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_specs["data"], direct_specs["data"]);
    assert_eq!(http_specs["meta"], direct_specs["meta"]);
    let direct_refs = store.list_refs("demo", Some("alpha"), 200, None).unwrap();
    let (status, _, http_refs) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/refs?q=alpha&limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_refs["data"], direct_refs["data"]);
    assert_eq!(http_refs["meta"], direct_refs["meta"]);

    // -- r1: percent-path rejections, query strictness, confirm bodies, HEAD -
    // Every row below is an error row: corpus_run asserts
    // content-type application/json for ALL rows, so a plain-text axum
    // rejection (e.g. PathRejection) fails here.
    let before_r1 = counters(&reader);
    corpus_run(
        &client,
        &base,
        vec![
            // Invalid percent-encoded UTF-8 in every path parameter.
            row("GET", "/projects/%ff", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%FF", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%zz", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%00", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%c0%af", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%e0%80%af", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%ff/refs", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs/%ff", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs/%FF", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs/%FF", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs/%ff", 400).code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/%ff/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/%FF/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/%ff",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/%FF",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row("POST", "/projects/%ff/archive", 400)
                .body(json!({"confirm":true}))
                .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/%ff/revisions/2/approve",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/%ff/approve",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            // Query decoding stays JSON-enveloped too.
            row("GET", "/projects?limit=%ff", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?limit=%zz", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?cursor=%ff", 400).code("VALIDATION_ERROR"),
            // Unknown query params on every GET route.
            row("GET", "/doctor?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs/REF-001?bogus=1", 400)
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs/SPEC-001?bogus=1", 400)
                .code("VALIDATION_ERROR"),
            // Unknown fields: approve, requirement DELETE, criteria (top + item).
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .body(json!({"confirm":false,"extra":1}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .body(json!({"confirm":true,"extra":1}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .body(json!({"confirm":false,"extra":1}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .body(json!({"confirm":true,"extra":1}))
            .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-004/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}],"extra":1}))
                .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-004/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x","bogus":1}]}))
                .code("VALIDATION_ERROR"),
            // Confirm bodies: absent/false/null -> 403, wrong types -> 400.
            row("POST", "/projects/proj-b/archive", 403).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-b/archive", 403)
                .raw("")
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-b/archive", 403)
                .body(json!({}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-b/archive", 403)
                .body(json!({"confirm":false}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-b/archive", 403)
                .body(json!({"confirm":null}))
                .code("CONFIRM_REQUIRED"),
            row("POST", "/projects/proj-b/archive", 400)
                .body(json!({"confirm":"true"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive", 400)
                .body(json!({"confirm":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive", 400)
                .ctype("text/plain")
                .body(json!({"confirm":true}))
                .code("VALIDATION_ERROR"),
            // Zero-length body with a non-JSON Content-Type is a 400 even
            // though the same empty body without one reaches the confirm gate.
            row("POST", "/projects/proj-b/archive", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                403,
            )
            .code("CONFIRM_REQUIRED"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                403,
            )
            .raw("")
            .code("CONFIRM_REQUIRED"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                403,
            )
            .body(json!({"confirm":null}))
            .code("CONFIRM_REQUIRED"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .body(json!({"confirm":"true"}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .ctype("text/plain")
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .ctype("text/plain")
            .raw("")
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                403,
            )
            .code("CONFIRM_REQUIRED"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                403,
            )
            .raw("")
            .code("CONFIRM_REQUIRED"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                403,
            )
            .body(json!({"confirm":null}))
            .code("CONFIRM_REQUIRED"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .body(json!({"confirm":"true"}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .ctype("text/plain")
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .ctype("text/plain")
            .raw("")
            .code("VALIDATION_ERROR"),
            // Unknown query params on every WRITE route, with a valid
            // body/confirm: only `ensure_only` stands between these and a
            // state change (the counters assert after this block pins it).
            row("POST", "/projects?bogus=1", 400)
                .body(json!({"slug":"bogus-query-proj","name":"Bogus Query Project"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive?bogus=1", 400)
                .body(json!({"confirm":true}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/refs?bogus=1", 400)
                .body(json!({"title":"Bogus Query Ref","version":"1","sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs?bogus=1", 400)
                .body(json!({"title":"Bogus Query Spec","content":"Bogus query content"}))
                .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions?bogus=1",
                400,
            )
            .body(json!({"content":"Bogus query draft"}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve?bogus=1",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs?bogus=1",
                400,
            )
            .body(json!({"title":"Bogus query req","body":"Bogus query body"}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004?bogus=1",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-004/criteria?bogus=1", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("VALIDATION_ERROR"),
            // Duplicate confirm keys (raw bodies, both orders) on archive,
            // requirement DELETE, and approve.
            row("POST", "/projects/proj-b/archive", 400)
                .raw(r#"{"confirm":true,"confirm":false}"#)
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive", 400)
                .raw(r#"{"confirm":false,"confirm":true}"#)
                .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .raw(r#"{"confirm":true,"confirm":false}"#)
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .raw(r#"{"confirm":false,"confirm":true}"#)
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .raw(r#"{"confirm":true,"confirm":false}"#)
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .raw(r#"{"confirm":false,"confirm":true}"#)
            .code("VALIDATION_ERROR"),
            // Whitespace-only confirm bodies are not empty bodies: 400,
            // never the 403 CONFIRM_REQUIRED an empty body gets.
            row("POST", "/projects/proj-b/archive", 400)
                .raw(" ")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive", 400)
                .raw("\n")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive", 400)
                .raw("  \r\n")
                .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .raw(" ")
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .raw("\n")
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004",
                400,
            )
            .raw("  \r\n")
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .raw(" ")
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .raw("\n")
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-001/revisions/2/approve",
                400,
            )
            .raw("  \r\n")
            .code("VALIDATION_ERROR"),
        ],
    )
    .await;
    assert_eq!(counters(&reader), before_r1, "4xx rows change no state");
    let (status, _, proj_b) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/proj-b",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(proj_b["data"]["archived_at"], Value::Null);
    let (status, _, spec_now) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/specs/SPEC-001",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(spec_now["data"]["status"], "DRAFT");
    assert_eq!(spec_now["data"]["rev"], 2);
    // HEAD on API routes: 401 without a token, 404 envelope with one.
    head_error(client.head(format!("{base}/doctor")), 401, "UNAUTHORIZED").await;
    head_error(client.head(format!("{base}/projects")), 401, "UNAUTHORIZED").await;
    head_error(
        client.head(format!("{base}/health")).bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    head_error(
        client.head(format!("{base}/doctor")).bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    head_error(
        client.head(format!("{base}/projects")).bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    head_error(
        client
            .head(format!("{base}/projects/demo"))
            .bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    head_error(
        client
            .head(format!("{base}/projects/demo/refs"))
            .bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    head_error(
        client
            .head(format!("{base}/projects/demo/specs/SPEC-001"))
            .bearer_auth(TOKEN),
        404,
        "NOT_FOUND",
    )
    .await;
    assert_eq!(counters(&reader), before_r1, "HEAD rows change no state");

    // -- Archive: confirm gate, then read-only lock ---------------------------
    let (status, _, archived) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/proj-e/archive",
        Some(&json!({"confirm":true})),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        archived["meta"],
        json!({"project":"proj-e","next_cursor":null})
    );
    assert_eq!(archived["data"]["slug"], "proj-e");
    assert!(archived["data"]["archived_at"].as_str().is_some());
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/proj-e/refs", 409)
                .body(json!({"title":"Late","version":"1","sha256":B64}))
                .code("CONFLICT"),
            row("GET", "/projects/proj-e", 200).data(json!({"slug":"proj-e"})),
        ],
    )
    .await;
    let (status, _, listed) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let slugs: Vec<&str> = listed["data"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["slug"].as_str().unwrap())
        .collect();
    assert!(
        !slugs.contains(&"proj-e"),
        "archived project leaves the list"
    );

    // =====================================================================
    // REST §§3.5-3.9: tasks, attestations, attention,
    // grants, events, export, webhooks. Rows are appended before the
    // first corpus server aborts, so `demo`, SPEC-001 rev1 (APPROVED,
    // AC-001 SPEC / AC-002 DETERMINISTIC) and SPEC-001 rev2 (DRAFT copy)
    // are the starting state. New spec SPEC-003 gets REQ-005 with
    // AC-005 SPEC, AC-006 DETERMINISTIC, AC-007 HUMAN.
    // =====================================================================
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/specs", 200)
                .body(json!({"title":"Workflow Spec","content":"Spec body three"}))
                .data(json!({"spec_key":"SPEC-003","rev":1,"status":"DRAFT"})),
            row("POST", "/projects/demo/specs/SPEC-003/revisions/1/reqs", 200)
                .body(json!({"title":"Workflow req","body":"Do the workflow"}))
                .data(json!({"req_key":"REQ-005","spec_key":"SPEC-003","rev":1})),
            row("PUT", "/projects/demo/reqs/REQ-005/criteria", 200)
                .body(json!({"mode":"append","criteria":[
                    {"kind":"SPEC","description":"Spec gate"},
                    {"kind":"DETERMINISTIC","description":"Deterministic gate"},
                    {"kind":"HUMAN","description":"Human gate"}]}))
                .data(json!({"ac_keys":["AC-005","AC-006","AC-007"]})),
            row("POST", "/projects/demo/specs/SPEC-003/revisions/1/approve", 200)
                .body(json!({"confirm":true}))
                .data(json!({"spec_key":"SPEC-003","rev":1,"status":"APPROVED","drifted_tasks":[]})),
            // -- batch-create error matrix (422 on DRAFT pin first) --------
            row("POST", "/projects/demo/tasks", 422)
                .body(json!({"spec_key":"SPEC-001","rev":2,"tasks":[{"title":"Draft pin","risk":"low","ac_keys":["AC-003"]}]}))
                .code("SPEC_NOT_APPROVED"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"],"bogus":1}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":[]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]},{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005","AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"],"depends_on":[]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"],"depends_on":["TASK-001","TASK-001"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-999"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"bogus","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-01","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":0,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}],"extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 404)
                .body(json!({"spec_key":"SPEC-999","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("NOT_FOUND"),
            row("POST", "/projects/unknown/tasks", 404)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("NOT_FOUND"),
            row("POST", "/projects/Bad/tasks", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 401).no_auth()
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("UNAUTHORIZED"),
            row("POST", "/projects/demo/tasks", 400).ctype("text/plain")
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks?bogus=1", 400)
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":["AC-005"]}]}))
                .code("VALIDATION_ERROR"),
            // -- batch-create success (idempotent) + replay ----------------
            row("POST", "/projects/demo/tasks", 200)
                .hdr("idempotency-key", "plan-1")
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[
                    {"title":"Auto task","risk":"low","ac_keys":["AC-005","AC-006"]},
                    {"title":"Dep task","risk":"low","ac_keys":["AC-005"],"depends_on":["TASK-001"]},
                    {"title":"Human task","risk":"low","ac_keys":["AC-007"]},
                    {"title":"Medium task","risk":"medium","ac_keys":["AC-005"]},
                    {"title":"Ambiguity task","risk":"low","ac_keys":["AC-007"]},
                    {"title":"Drift task","risk":"low","ac_keys":["AC-005"]}]}))
                .data(json!({"task_keys":["TASK-001","TASK-002","TASK-003","TASK-004","TASK-005","TASK-006"],"state":"DRAFT"})),
            row("POST", "/projects/demo/tasks", 409)
                .hdr("idempotency-key", "plan-1")
                .body(json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"Changed","risk":"low","ac_keys":["AC-005"]}]}))
                .code("IDEMPOTENCY_CONFLICT"),
        ],
    )
    .await;
    // Replay of the identical plan returns the identical body + header.
    let plan_body = json!({"spec_key":"SPEC-003","rev":1,"tasks":[
        {"title":"Auto task","risk":"low","ac_keys":["AC-005","AC-006"]},
        {"title":"Dep task","risk":"low","ac_keys":["AC-005"],"depends_on":["TASK-001"]},
        {"title":"Human task","risk":"low","ac_keys":["AC-007"]},
        {"title":"Medium task","risk":"medium","ac_keys":["AC-005"]},
        {"title":"Ambiguity task","risk":"low","ac_keys":["AC-007"]},
        {"title":"Drift task","risk":"low","ac_keys":["AC-005"]}]});
    // Replay of the identical keyed plan: 200 + replay header + the
    // original TASK-001..006 body, and no new effects (counters pinned).
    let before_plan_replay = counters(&reader);
    let req = corpus_req(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks",
        Some(&plan_body),
    )
    .header("idempotency-key", "plan-1");
    let replayed = req.send().await.unwrap();
    assert_eq!(replayed.status().as_u16(), 200);
    assert_eq!(replayed.headers()["x-idempotent-replay"], "true");
    let replayed_body: Value = replayed.json().await.unwrap();
    assert_eq!(
        replayed_body["data"],
        json!({"task_keys":["TASK-001","TASK-002","TASK-003","TASK-004","TASK-005","TASK-006"],"state":"DRAFT"})
    );
    assert_eq!(
        counters(&reader),
        before_plan_replay,
        "plan replay has no new effects"
    );

    // -- ready / dispatch / claim ------------------------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/tasks/TASK-002/ready", 422).code("DEPENDENCY_UNMET"),
            row("POST", "/projects/demo/tasks/TASK-999/ready", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/tasks/TASK-01/ready", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/%ff/ready", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/ready", 400)
                .body(json!({"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/ready?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/ready", 401).no_auth().code("UNAUTHORIZED"),
            row("POST", "/projects/demo/tasks/TASK-001/ready", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/ready", 200)
                .data(json!({"task_key":"TASK-001","state":"READY"})),
            row("POST", "/projects/demo/tasks/TASK-001/ready", 409).code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/tasks/TASK-003/ready", 200)
                .data(json!({"task_key":"TASK-003","state":"READY"})),
            row("POST", "/projects/demo/tasks/TASK-004/ready", 200)
                .data(json!({"task_key":"TASK-004","state":"READY"})),
            row("POST", "/projects/demo/tasks/TASK-005/ready", 200)
                .data(json!({"task_key":"TASK-005","state":"READY"})),
            row("POST", "/projects/demo/tasks/TASK-006/ready", 200)
                .data(json!({"task_key":"TASK-006","state":"READY"})),
            // dispatch: static segment wins over {task_key}
            // Static POST dispatch wins the path; GET there is the
            // router fallback 404 (no GET dispatch handler exists).
            row("GET", "/projects/demo/tasks/dispatch", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/tasks/dispatch", 200)
                .body(json!({"task_keys":["TASK-002"]}))
                .data(json!({"dispatched":[],"blocked":[{"task_key":"TASK-002","reason":"INVALID_TRANSITION"}]})),
            row("POST", "/projects/demo/tasks/dispatch", 400)
                .body(json!({"task_keys":["TASK-001","TASK-001"]}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/dispatch", 200)
                .hdr("idempotency-key", "dispatch-1")
                .body(json!({"task_keys":["TASK-001","TASK-999","TASK-002","TASK-01"]}))
                .data(json!({"dispatched":["TASK-001"],"blocked":[
                    {"task_key":"TASK-999","reason":"NOT_FOUND"},
                    {"task_key":"TASK-002","reason":"INVALID_TRANSITION"},
                    {"task_key":"TASK-01","reason":"VALIDATION_ERROR"}]})),
            row("POST", "/projects/demo/tasks/dispatch", 409)
                .hdr("idempotency-key", "dispatch-1")
                .body(json!({"task_keys":["TASK-003"]}))
                .code("IDEMPOTENCY_CONFLICT"),
            row("POST", "/projects/demo/tasks/dispatch", 400)
                .body(json!({"task_keys":[]})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/dispatch", 400)
                .body(json!({})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/dispatch", 400)
                .body(json!({"task_keys":["TASK-003"],"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/dispatch", 401).no_auth()
                .body(json!({"task_keys":["TASK-003"]})).code("UNAUTHORIZED"),
            row("POST", "/projects/demo/tasks/dispatch", 400).ctype("text/plain")
                .body(json!({"task_keys":["TASK-003"]})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/dispatch?bogus=1", 400)
                .body(json!({"task_keys":["TASK-003"]})).code("VALIDATION_ERROR"),
            // claim TASK-001 with an idempotency key, then replay/conflict
            // Unknown query / empty-body content type: no state change.
            row("POST", "/projects/demo/tasks/TASK-001/claim?bogus=1", 400)
                .body(json!({"agent_name":"writer"})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/claim", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/claim", 200)
                .hdr("idempotency-key", "claim-1")
                .body(json!({"agent_name":"writer"}))
                .data(json!({"task_key":"TASK-001","state":"IN_PROGRESS","pinned_criteria":["AC-005","AC-006"]})),
            row("POST", "/projects/demo/tasks/TASK-001/claim", 409)
                .hdr("idempotency-key", "claim-1")
                .body(json!({"agent_name":"other"})).code("IDEMPOTENCY_CONFLICT"),
            row("POST", "/projects/demo/tasks/TASK-001/claim", 409)
                .body(json!({"agent_name":"writer"})).code("CONFLICT"),
            row("POST", "/projects/demo/tasks/TASK-003/claim", 409)
                .body(json!({})).code("INVALID_TRANSITION"),
            // Empty body with no Content-Type is accepted transport here
            // (state guard still answers 409, not a body 400).
            row("POST", "/projects/demo/tasks/TASK-003/claim", 409)
                .code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/tasks/TASK-999/claim", 404)
                .body(json!({})).code("NOT_FOUND"),
            row("POST", "/projects/demo/tasks/TASK-01/claim", 400)
                .body(json!({})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/%ff/claim", 400)
                .body(json!({})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/claim", 400)
                .body(json!({"agent_name":"x","extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/claim", 400)
                .body(json!({"agent_name":"  "})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/claim", 401).no_auth()
                .body(json!({})).code("UNAUTHORIZED"),
            // task detail / list basics
            row("GET", "/projects/demo/tasks/TASK-001?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-001", 200)
                .data(json!({"task_key":"TASK-001","state":"IN_PROGRESS","claimed_by":"writer",
                    "criteria":[{"ac_key":"AC-005"},{"ac_key":"AC-006"}],"depends_on":[]})),
            row("GET", "/projects/demo/tasks/TASK-999", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/tasks/TASK-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/%ff", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/tasks/TASK-001", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/tasks?state=BOGUS", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?risk=BOGUS", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?spec_key=SPEC-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?limit=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?state=IN_PROGRESS", 200)
                .data(json!({"tasks":[{"task_key":"TASK-001","state":"IN_PROGRESS"}]})),
            row("GET", "/projects/demo/tasks?risk=medium", 200)
                .data(json!({"tasks":[{"task_key":"TASK-004","risk":"medium"}]})),
            row("GET", "/projects/demo/tasks?spec_key=SPEC-003&limit=200", 200),
            row("DELETE", "/projects/demo/tasks/TASK-001", 404).code("NOT_FOUND"),
        ],
    )
    .await;
    // Keyed claim replay: identical body, replay header, no new effects.
    let before_claim_replay = counters(&reader);
    let req = corpus_req(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks/TASK-001/claim",
        Some(&json!({"agent_name":"writer"})),
    )
    .header("idempotency-key", "claim-1");
    let replayed = req.send().await.unwrap();
    assert_eq!(replayed.status().as_u16(), 200);
    assert_eq!(replayed.headers()["x-idempotent-replay"], "true");
    let replayed_body: Value = replayed.json().await.unwrap();
    assert_eq!(
        replayed_body["data"],
        json!({"task_key":"TASK-001","state":"IN_PROGRESS","pinned_criteria":["AC-005","AC-006"]})
    );
    assert_eq!(
        counters(&reader),
        before_claim_replay,
        "claim replay has no new effects"
    );

    // -- artifact / attest / evaluate: TASK-001 auto-delivery --------------
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/tasks/TASK-001/artifact?bogus=1", 400)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .data(json!({"task_key":"TASK-001","state":"SUBMITTED","voided_attestations":0})),
            row("POST", "/projects/demo/tasks/TASK-001/artifact", 400)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":"xyz"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/artifact", 400)
                .body(json!({"artifact_hash":A64})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/artifact", 400)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64,"extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/artifact", 400).ctype("text/plain")
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/artifact", 401).no_auth()
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .code("UNAUTHORIZED"),
            row("POST", "/projects/demo/tasks/TASK-003/artifact", 409)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/tasks/TASK-999/artifact", 404)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/tasks/%ff/artifact", 400)
                .body(json!({"artifact_uri":"https://example.invalid/build/1","artifact_hash":A64}))
                .code("VALIDATION_ERROR"),
            // attest error matrix (hash mismatch is a 409, state too)
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 409)
                .body(json!({"ac_key":"AC-005","artifact_hash":B64,"status":"PASS"}))
                .code("ARTIFACT_HASH_MISMATCH"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 400)
                .body(json!({"ac_key":"AC-005","artifact_hash":A64,"status":"BOGUS"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 400)
                .body(json!({"ac_key":"AC-01","artifact_hash":A64,"status":"PASS"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 400)
                .body(json!({"ac_key":"AC-005","artifact_hash":A64}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 400)
                .body(json!({"ac_key":"AC-005","artifact_hash":A64,"status":"PASS","extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/attestations", 409)
                .body(json!({"ac_key":"AC-007","artifact_hash":A64,"status":"PASS"}))
                .code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 401).no_auth()
                .body(json!({"ac_key":"AC-005","artifact_hash":A64,"status":"PASS"}))
                .code("UNAUTHORIZED"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations?bogus=1", 400)
                .body(json!({"ac_key":"AC-005","artifact_hash":A64,"status":"PASS"}))
                .code("VALIDATION_ERROR"),
            // first real receipt, keyed for replay below
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 200)
                .hdr("idempotency-key", "attest-1")
                .body(json!({"ac_key":"AC-005","artifact_hash":A64,"status":"PASS","summary":"spec ok"}))
                .data(json!({"att_key":"ATT-001","task_state":"EVALUATING","missing_gates":["AC-006"]})),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 409)
                .hdr("idempotency-key", "attest-1")
                .body(json!({"ac_key":"AC-006","artifact_hash":A64,"status":"PASS"}))
                .code("IDEMPOTENCY_CONFLICT"),
            // changing the artifact hash voids the live receipt
            row("POST", "/projects/demo/tasks/TASK-001/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/build/2","artifact_hash":B64}))
                .data(json!({"task_key":"TASK-001","state":"SUBMITTED","voided_attestations":1})),
            row("GET", "/projects/demo/tasks/TASK-001/attestations", 200)
                .data(json!({"attestations":[]})),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?include_voided=true", 200)
                .data(json!({"attestations":[{"att_key":"ATT-001","void_reason":"ARTIFACT_HASH_CHANGED"}]})),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?include_voided=yes", 400)
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?include_voided=1", 400)
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-999/attestations", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/tasks/%ff/attestations", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-001/attestations?limit=abc", 400).code("VALIDATION_ERROR"),
        ],
    )
    .await;
    // Attest replay is byte-identical to the first (shaped) body.
    let before_attest_replay = counters(&reader);
    let req = corpus_req(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks/TASK-001/attestations",
        Some(&json!({"ac_key":"AC-005","artifact_hash":A64,"status":"PASS","summary":"spec ok"})),
    )
    .header("idempotency-key", "attest-1");
    let replayed = req.send().await.unwrap();
    assert_eq!(replayed.status().as_u16(), 200);
    assert_eq!(replayed.headers()["x-idempotent-replay"], "true");
    let replayed_body: Value = replayed.json().await.unwrap();
    assert_eq!(
        replayed_body["data"],
        json!({"att_key":"ATT-001","task_state":"EVALUATING","missing_gates":["AC-006"]})
    );
    assert_eq!(
        counters(&reader),
        before_attest_replay,
        "attest replay has no new effects"
    );
    // Exact shaped keys for a completing attest (no decision/reasons).
    let (status, _, first_b) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks/TASK-001/attestations",
        Some(&json!({"ac_key":"AC-005","artifact_hash":B64,"status":"PASS"})),
    )
    .await;
    assert_eq!(status, 200);
    let keys: Vec<&str> = first_b["data"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, vec!["att_key", "missing_gates", "task_state"]);
    assert_eq!(first_b["data"]["att_key"], "ATT-002");
    assert_eq!(first_b["data"]["missing_gates"], json!(["AC-006"]));
    let (status, _, delivered) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks/TASK-001/attestations",
        Some(&json!({"ac_key":"AC-006","artifact_hash":B64,"status":"PASS","attestor":"ci"})),
    )
    .await;
    assert_eq!(status, 200);
    let keys: Vec<&str> = delivered["data"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        vec!["att_key", "grant_key", "missing_gates", "task_state"]
    );
    assert_eq!(delivered["data"]["task_state"], "DELIVERED");
    assert_eq!(delivered["data"]["grant_key"], "GRT-001");
    assert_eq!(delivered["data"]["missing_gates"], json!([]));
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/tasks/TASK-001/evaluate", 409).code("INVALID_TRANSITION"),
            row("POST", "/projects/demo/tasks/TASK-001/attestations", 409)
                .body(json!({"ac_key":"AC-005","artifact_hash":B64,"status":"PASS"}))
                .code("INVALID_TRANSITION"),
            // dependency now delivered: ready, dispatch, claim, deliver TASK-002
            row("POST", "/projects/demo/tasks/TASK-002/ready", 200)
                .data(json!({"task_key":"TASK-002","state":"READY"})),
            row("POST", "/projects/demo/tasks/dispatch", 200)
                .body(json!({"task_keys":["TASK-002","TASK-003","TASK-004","TASK-005","TASK-006"]}))
                .data(json!({"dispatched":["TASK-002","TASK-003","TASK-004","TASK-005","TASK-006"],"blocked":[]})),
            row("POST", "/projects/demo/tasks/TASK-002/claim", 200)
                .body(json!({"agent_name":"writer"}))
                .data(json!({"task_key":"TASK-002","state":"IN_PROGRESS","pinned_criteria":["AC-005"]})),
            row("POST", "/projects/demo/tasks/TASK-002/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/build/3","artifact_hash":D64}))
                .data(json!({"task_key":"TASK-002","state":"SUBMITTED","voided_attestations":0})),
            row("POST", "/projects/demo/tasks/TASK-002/attestations", 200)
                .body(json!({"ac_key":"AC-005","artifact_hash":D64,"status":"PASS"}))
                .data(json!({"task_state":"DELIVERED","grant_key":"GRT-002","missing_gates":[]})),
            row("GET", "/projects/demo/tasks/TASK-002", 200)
                .data(json!({"task_key":"TASK-002","state":"DELIVERED","depends_on":["TASK-001"]})),
        ],
    )
    .await;

    // -- human-only task, ambiguity, attention -----------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/tasks/TASK-003/claim", 200)
                .body(json!({"agent_name":"writer"}))
                .data(json!({"task_key":"TASK-003","state":"IN_PROGRESS","pinned_criteria":["AC-007"]})),
            row("POST", "/projects/demo/tasks/TASK-003/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/human","artifact_hash":C64}))
                .data(json!({"task_key":"TASK-003","state":"SUBMITTED"})),
            row("POST", "/projects/demo/tasks/TASK-003/attestations", 400)
                .body(json!({"ac_key":"AC-007","artifact_hash":C64,"status":"PASS"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/evaluate", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/evaluate?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-003/evaluate", 401).no_auth().code("UNAUTHORIZED"),
            row("POST", "/projects/demo/tasks/TASK-003/evaluate", 400)
                .body(json!({"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-999/evaluate", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/tasks/%ff/evaluate", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/claim", 200)
                .body(json!({"agent_name":"writer"}))
                .data(json!({"task_key":"TASK-005","state":"IN_PROGRESS"})),
            row("POST", "/projects/demo/tasks/TASK-005/ambiguity", 400)
                .body(json!({"reason":"  "})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/ambiguity", 400)
                .body(json!({"reason":"unclear","extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/ambiguity?bogus=1", 400)
                .body(json!({"reason":"unclear requirement"})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/ambiguity", 200)
                .body(json!({"reason":"unclear requirement"}))
                .data(json!({"task_key":"TASK-005","state":"NEEDS_ATTENTION","attention_key":"ATN-001"})),
            row("POST", "/projects/demo/tasks/TASK-004/claim", 200)
                .body(json!({"agent_name":"writer"}))
                .data(json!({"task_key":"TASK-004","state":"IN_PROGRESS"})),
            row("POST", "/projects/demo/tasks/TASK-004/artifact", 400)
                .body(json!({"artifact_uri":"https://example.invalid/medium","artifact_hash":E64,"ambiguity":true}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-004/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/medium","artifact_hash":E64,"ambiguity":true,"summary":"maybe unclear"}))
                .data(json!({"task_key":"TASK-004","state":"NEEDS_ATTENTION","attention_key":"ATN-002","voided_attestations":0})),
        ],
    )
    .await;
    // Explicit evaluate on TASK-003 opens its attention item (ATN-003,
    // after ATN-001/002 above) and the shaped body has exactly the
    // MCP evaluate keys.
    let (status, _, evaluated) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks/TASK-003/evaluate",
        Some(&json!({})),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        evaluated["meta"],
        json!({"project":"demo","next_cursor":null})
    );
    let keys: Vec<&str> = evaluated["data"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, vec!["decision", "reasons", "task_state"]);
    assert_eq!(evaluated["data"]["task_state"], "NEEDS_ATTENTION");
    assert_eq!(evaluated["data"]["decision"], "NEEDS_ATTENTION");
    assert_eq!(evaluated["data"]["reasons"][0]["code"], "HUMAN_CRITERION");
    corpus_run(
        &client,
        &base,
        vec![
            row("GET", "/projects/demo/attention?status=OPEN", 200)
                .data(json!({"items":[
                    {"attention_key":"ATN-001","task_key":"TASK-005","status":"OPEN"},
                    {"attention_key":"ATN-002","task_key":"TASK-004","status":"OPEN"},
                    {"attention_key":"ATN-003","task_key":"TASK-003","status":"OPEN"}]})),
            row("GET", "/projects/demo/attention?status=RESOLVED", 200).data(json!({"items":[]})),
            row("GET", "/projects/demo/attention?status=BOGUS", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention?limit=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention/ATN-003", 200).data(json!({
                "attention_key":"ATN-003","task_key":"TASK-003","status":"OPEN",
                "reasons":[{"code":"HUMAN_CRITERION"}],
                "task_title":"Human task","gates":{"HUMAN":"SIGN"},
                "task":{"task_key":"TASK-003","gates":{"HUMAN":"SIGN"}},"attestations":[]})),
            row("GET", "/projects/demo/attention/ATN-999", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/attention/ATN-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention/%ff", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/attention/ATN-003", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/attention/ATN-003?bogus=1", 400).code("VALIDATION_ERROR"),
            // -- resolve error matrix on ATN-003 (no state change) ---------
            row("POST", "/projects/demo/attention/ATN-003/resolve", 403)
                .body(json!({"decision":"APPROVE"})).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 403)
                .body(json!({"decision":"APPROVE","confirm":false})).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 403).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 400)
                .body(json!({"decision":"BOGUS","confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 400)
                .body(json!({"confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 400)
                .body(json!({"decision":"REJECT","override":true,"confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 400)
                .body(json!({"decision":"APPROVE","override":true,"confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 400)
                .body(json!({"decision":"APPROVE","confirm":true,"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 400)
                .body(json!({"decision":"APPROVE","confirm":"true"})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 401).no_auth()
                .body(json!({"decision":"APPROVE","confirm":true})).code("UNAUTHORIZED"),
            row("POST", "/projects/demo/attention/ATN-999/resolve", 404)
                .body(json!({"decision":"APPROVE","confirm":true})).code("NOT_FOUND"),
            row("POST", "/projects/demo/attention/ATN-01/resolve", 400)
                .body(json!({"decision":"APPROVE","confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/%ff/resolve", 400)
                .body(json!({"decision":"APPROVE","confirm":true})).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention/ATN-003", 200)
                .data(json!({"attention_key":"ATN-003","status":"OPEN","task_key":"TASK-003"})),
            row("POST", "/projects/demo/attention/ATN-003/resolve?bogus=1", 400)
                .body(json!({"decision":"APPROVE","confirm":true})).code("VALIDATION_ERROR"),
            // -- resolve ATN-001 REQUEST_REVISION, ATN-002 REJECT ----------
            row("POST", "/projects/demo/attention/ATN-001/resolve", 200)
                .body(json!({"decision":"REQUEST_REVISION","confirm":true}))
                .data(json!({"attention_key":"ATN-001","task_key":"TASK-005","task_state":"IN_PROGRESS"})),
            row("POST", "/projects/demo/attention/ATN-002/resolve", 200)
                .body(json!({"decision":"REJECT","confirm":true,"comment":"not deliverable"}))
                .data(json!({"attention_key":"ATN-002","task_key":"TASK-004","task_state":"REJECTED"})),
            row("POST", "/projects/demo/attention/ATN-002/resolve", 409)
                .body(json!({"decision":"REJECT","confirm":true})).code("CONFLICT"),
            // -- cancel TASK-005 (back IN_PROGRESS after revision request) -
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 403).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 403)
                .body(json!({"reason":"stop"})).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 403)
                .body(json!({"reason":"stop","confirm":false})).code("CONFIRM_REQUIRED"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 400)
                .body(json!({"confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 400)
                .body(json!({"reason":"  ","confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 400)
                .body(json!({"reason":"stop","confirm":true,"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-999/cancel", 404)
                .body(json!({"reason":"stop","confirm":true})).code("NOT_FOUND"),
            row("GET", "/projects/demo/tasks/TASK-005", 200)
                .data(json!({"task_key":"TASK-005","state":"IN_PROGRESS"})),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel?bogus=1", 400)
                .body(json!({"reason":"superseded","confirm":true})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 200)
                .hdr("idempotency-key", "cancel-1")
                .body(json!({"reason":"superseded","confirm":true}))
                .data(json!({"task_key":"TASK-005","state":"CANCELED"})),
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 409)
                .body(json!({"reason":"again","confirm":true})).code("INVALID_TRANSITION"),
        ],
    )
    .await;
    // Override-approve ATN-003 with a keyed replay pin.
    let (status, _, approved) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/attention/ATN-003/resolve",
        Some(
            &json!({"decision":"APPROVE","override":true,"comment":"human accepts","confirm":true}),
        ),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(approved["data"]["task_state"], "DELIVERED");
    assert_eq!(approved["data"]["grant_key"], "GRT-003");
    assert_eq!(approved["data"]["grant_mode"], "HUMAN_OVERRIDE");
    let req = corpus_req(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/tasks/TASK-005/cancel",
        Some(&json!({"reason":"superseded","confirm":true})),
    )
    .header("idempotency-key", "cancel-1");
    let replayed = req.send().await.unwrap();
    assert_eq!(replayed.status().as_u16(), 200);
    assert_eq!(replayed.headers()["x-idempotent-replay"], "true");
    let replayed_body: Value = replayed.json().await.unwrap();
    assert_eq!(
        replayed_body["data"],
        json!({"task_key":"TASK-005","state":"CANCELED"})
    );
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/tasks/TASK-005/cancel", 409)
                .hdr("idempotency-key", "cancel-1")
                .body(json!({"reason":"changed","confirm":true})).code("IDEMPOTENCY_CONFLICT"),
            row("POST", "/projects/demo/attention/ATN-003/resolve", 409)
                .body(json!({"decision":"APPROVE","override":true,"comment":"human accepts","confirm":true})).code("CONFLICT"),
            row("GET", "/projects/demo/attention?status=RESOLVED", 200)
                .data(json!({"items":[
                    {"attention_key":"ATN-001","status":"RESOLVED","decision":"REQUEST_REVISION"},
                    {"attention_key":"ATN-002","status":"RESOLVED","decision":"REJECT"},
                    {"attention_key":"ATN-003","status":"RESOLVED","decision":"APPROVE"}]})),
        ],
    )
    .await;

    // -- grants --------------------------------------------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("GET", "/projects/demo/grants", 200).data(json!({"grants":[
                {"grant_key":"GRT-001","task_key":"TASK-001","mode":"AUTO","spec_key":"SPEC-003","rev":1},
                {"grant_key":"GRT-002","task_key":"TASK-002","mode":"AUTO"},
                {"grant_key":"GRT-003","task_key":"TASK-003","mode":"HUMAN_OVERRIDE"}]})),
            row("GET", "/projects/demo/grants?task_key=TASK-001", 200)
                .data(json!({"grants":[{"grant_key":"GRT-001","task_key":"TASK-001"}]})),
            row("GET", "/projects/demo/grants?task_key=TASK-999", 200).data(json!({"grants":[]})),
            row("GET", "/projects/demo/grants?task_key=TASK-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants?limit=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants/GRT-001?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants/GRT-001", 200).data(json!({
                "grant_key":"GRT-001","task_key":"TASK-001","mode":"AUTO","spec_key":"SPEC-003",
                "prev_hash":"GENESIS"})),
            row("GET", "/projects/demo/grants/GRT-999", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/grants/GRT-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants/%ff", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/grants/GRT-001", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/grants/verify", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/grants/verify", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/grants/verify", 200)
                .body(json!({})).data(json!({"verified":3})),
            row("POST", "/projects/demo/grants/verify", 200)
                .body(json!({"grant_key":"GRT-001"})).data(json!({"verified":1})),
            row("POST", "/projects/demo/grants/verify", 200)
                .data(json!({"verified":3})),
            row("POST", "/projects/demo/grants/verify", 400)
                .body(json!({"grant_key":"GRT-01"})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/grants/verify", 400)
                .body(json!({"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/grants/verify?bogus=1", 400)
                .body(json!({})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/grants/verify", 401).no_auth()
                .body(json!({})).code("UNAUTHORIZED"),
            row("POST", "/projects/unknown/grants/verify", 404)
                .body(json!({})).code("NOT_FOUND"),
            row("POST", "/projects/demo/grants/GRT-001", 404)
                .body(json!({})).code("NOT_FOUND"),
        ],
    )
    .await;
    // Verify beyond the tip: 409 CONFLICT whose error carries
    // details.grant_key (the first broken key), per REST §2/§3.8.
    let (status, _, broken) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/grants/verify",
        Some(&json!({"grant_key":"GRT-999"})),
    )
    .await;
    assert_eq!(status, 409);
    assert_eq!(broken["error"]["code"], "CONFLICT");
    assert!(broken["error"]["details"]["grant_key"].as_str().is_some());
    assert_eq!(broken["error"]["details"]["grant_key"], "GRT-004");

    // -- events ----------------------------------------------------------------
    let (status, _, all_events) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/events?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let event_ids: Vec<String> = all_events["data"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event_id"].as_str().unwrap().to_owned())
        .collect();
    assert!(event_ids.len() >= 10);
    let mut sorted_ids = event_ids.clone();
    sorted_ids.sort();
    assert_eq!(event_ids, sorted_ids, "events ascending by id");
    let first_event_keys: Vec<&str> = all_events["data"]["events"][0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        first_event_keys,
        vec![
            "actor",
            "created_at",
            "entity_key",
            "event_id",
            "payload",
            "project",
            "source",
            "type"
        ]
    );
    assert_eq!(all_events["meta"]["project"], "demo");
    assert_eq!(all_events["meta"]["next_cursor"], Value::Null);
    let since_first = format!("/projects/demo/events?since={}&limit=200", event_ids[0]);
    let (status, _, since_body) =
        corpus_call(&client, &base, reqwest::Method::GET, &since_first, None).await;
    assert_eq!(status, 200);
    let since_ids: Vec<String> = since_body["data"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event_id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(since_ids.as_slice(), &event_ids[1..], "since is exclusive");
    let since_last = format!(
        "/projects/demo/events?since={}",
        event_ids[event_ids.len() - 1]
    );
    let (status, _, tail) =
        corpus_call(&client, &base, reqwest::Method::GET, &since_last, None).await;
    assert_eq!(status, 200);
    assert_eq!(tail["data"]["events"], json!([]));
    let (status, _, foreign) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/proj-b/events?limit=1",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let foreign_id = foreign["data"]["events"][0]["event_id"]
        .as_str()
        .unwrap()
        .to_owned();
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "GET",
                &format!("/projects/demo/events?since={foreign_id}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            row(
                "GET",
                &format!("/projects/demo/events?event_id={foreign_id}"),
                200,
            )
            .data(json!({"events":[]})),
            row(
                "GET",
                &format!(
                    "/projects/demo/events?event_id={}&order=desc&type=project.created&q=PROJECT",
                    event_ids[0]
                ),
                200,
            )
            .data(json!({"events":[{"event_id":event_ids[0]}]})),
            row("GET", "/projects/demo/events?q=%FF", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?since=now", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?event_id=bad", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?order=bad", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?type=bad", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?since=bogus", 400).code("VALIDATION_ERROR"),
            row(
                "GET",
                "/projects/demo/events?since=01ARZ3NDEKTSV4RRFFQ69G5FAV",
                400,
            )
            .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?limit=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/events", 404).code("NOT_FOUND"),
            row("GET", "/projects/Bad/events", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events/%ff", 404).code("NOT_FOUND"),
            row("GET", "/projects/%ff/events", 400).code("VALIDATION_ERROR"),
        ],
    )
    .await;
    // wrong-binding events cursor: minted without `since`, reused with one
    let (status, _, ev_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/events?limit=2",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let ev_cursor = ev_page1["meta"]["next_cursor"].as_str().unwrap().to_owned();
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "GET",
                &format!(
                    "/projects/demo/events?since={}&limit=2&cursor={ev_cursor}",
                    event_ids[0]
                ),
                400,
            )
            .code("VALIDATION_ERROR"),
        ],
    )
    .await;

    // -- export markdown --------------------------------------------------------
    let res = client
        .get(format!("{base}/projects/demo/export/markdown"))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    assert_eq!(
        res.headers()["content-type"],
        "text/markdown; charset=utf-8"
    );
    assert_eq!(res.headers()["cache-control"], "no-store");
    let exported = res.text().await.unwrap();
    assert_eq!(exported, store.export_markdown("demo", None).unwrap());
    assert!(exported.starts_with("# Report: Demo Project\n"));
    assert!(exported.contains("TASK-001") && exported.contains("GRT-001"));
    let res = client
        .get(format!(
            "{base}/projects/demo/export/markdown?spec_key=SPEC-003"
        ))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let exported_one = res.text().await.unwrap();
    assert_eq!(
        exported_one,
        store.export_markdown("demo", Some("SPEC-003")).unwrap()
    );
    assert!(exported_one.contains("SPEC-003") && !exported_one.contains("SPEC-001"));
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "GET",
                "/projects/demo/export/markdown?spec_key=SPEC-999",
                404,
            )
            .code("NOT_FOUND"),
            row(
                "GET",
                "/projects/demo/export/markdown?spec_key=SPEC-01",
                400,
            )
            .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/export/markdown?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/unknown/export/markdown", 404).code("NOT_FOUND"),
            row("GET", "/projects/Bad/export/markdown", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/%ff/export/markdown", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/export/markdown", 401)
                .no_auth()
                .code("UNAUTHORIZED"),
        ],
    )
    .await;

    // -- webhooks --------------------------------------------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"http://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"https://example.invalid/hook","events":[],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"https://example.invalid/hook","events":["*","*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"https://example.invalid/hook","events":["task.delivered","task.delivered"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"https://example.invalid/hook","events":["bogus.type"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET","extra":1}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 401).no_auth()
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("UNAUTHORIZED"),
            row("POST", "/projects/demo/webhooks", 400).ctype("text/plain")
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks?bogus=1", 400)
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/unknown/webhooks", 404)
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/webhooks", 200)
                .hdr("idempotency-key", "wh-reg-1")
                .body(json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .data(json!({"wh_key":"WH-001","url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET","enabled":true})),
            row("POST", "/projects/demo/webhooks", 409)
                .hdr("idempotency-key", "wh-reg-1")
                .body(json!({"url":"https://example.invalid/other","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .code("IDEMPOTENCY_CONFLICT"),
            row("GET", "/projects/demo/webhooks", 200)
                .data(json!({"webhooks":[{"wh_key":"WH-001","enabled":true}]})),
            row("GET", "/projects/demo/webhooks?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks?limit=201", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks?limit=abc", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks/outbox", 200)
                .data(json!({"outbox":[{"wh_key":"WH-001","status":"PENDING"}]})),
            row("GET", "/projects/demo/webhooks/outbox?status=PENDING", 200)
                .data(json!({"outbox":[{"wh_key":"WH-001","status":"PENDING"}]})),
            row("GET", "/projects/demo/webhooks/outbox?status=BOGUS", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks/outbox?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks/outbox?limit=0", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks/flush", 404).code("NOT_FOUND"),
            row("POST", "/projects/demo/webhooks/flush", 400)
                .body(json!({"retry_dead":"yes"})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks/flush", 400)
                .body(json!({"extra":1})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks/flush?bogus=1", 400)
                .body(json!({})).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks/flush", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks/flush", 401).no_auth()
                .body(json!({})).code("UNAUTHORIZED"),
            row("POST", "/projects/demo/webhooks?bogus=1", 400).body(json!({})).code("VALIDATION_ERROR"),
        ],
    )
    .await;
    // Registered hook exposes exactly the projection keys (secret_ref
    // name only, never a resolved value or extra field).
    let (status, _, hooks) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let hook_keys: Vec<&str> = hooks["data"]["webhooks"][0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        hook_keys,
        vec![
            "created_at",
            "enabled",
            "events",
            "id",
            "project",
            "secret_ref",
            "url",
            "wh_key"
        ]
    );
    assert_eq!(
        hooks["data"]["webhooks"][0]["secret_ref"],
        "env:DELIVER_TEST_SECRET"
    );
    // Outbox rows expose exactly this key set: no `lease_token`, no
    // resolved secret, nothing else (exact-key oracle like hooks above).
    let (status, _, outbox_row) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks/outbox?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let outbox_keys: Vec<&str> = outbox_row["data"]["outbox"][0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        outbox_keys,
        vec![
            "attempts",
            "created_at",
            "event_id",
            "event_type",
            "id",
            "last_error",
            "lease_until",
            "next_attempt_at",
            "sent_at",
            "status",
            "task_key",
            "task_title",
            "wh_key"
        ]
    );
    assert!(!outbox_keys.contains(&"lease_token"));
    // Flush returns exactly {queued:<int>} and replays identically.
    let (status, _, flushed) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/webhooks/flush",
        Some(&json!({})),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        flushed["meta"],
        json!({"project":"demo","next_cursor":null})
    );
    let flush_keys: Vec<&str> = flushed["data"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(flush_keys, vec!["queued"]);
    assert!(flushed["data"]["queued"].as_u64().is_some_and(|n| n >= 1));
    let (status, _, flushed_dead) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/webhooks/flush",
        Some(&json!({"retry_dead":true})),
    )
    .await;
    assert_eq!(status, 200);
    assert!(
        flushed_dead["data"]["queued"]
            .as_u64()
            .is_some_and(|n| n >= 1)
    );
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/webhooks", 200)
                .body(json!({"url":"https://example.invalid/delivered","events":["task.delivered"],"secret_ref":"env:DELIVER_TEST_SECRET"}))
                .data(json!({"wh_key":"WH-002","events":["task.delivered"],"enabled":true})),
            row("DELETE", "/projects/demo/webhooks/WH-001", 403).code("CONFIRM_REQUIRED"),
            row("DELETE", "/projects/demo/webhooks/WH-001", 403).body(json!({})).code("CONFIRM_REQUIRED"),
            row("DELETE", "/projects/demo/webhooks/WH-001", 403).body(json!({"confirm":false})).code("CONFIRM_REQUIRED"),
            row("DELETE", "/projects/demo/webhooks/WH-001", 400).body(json!({"confirm":true,"extra":1})).code("VALIDATION_ERROR"),
            row("DELETE", "/projects/demo/webhooks/WH-001", 400).body(json!({"confirm":"true"})).code("VALIDATION_ERROR"),
            row("DELETE", "/projects/demo/webhooks/WH-999", 404).body(json!({"confirm":true})).code("NOT_FOUND"),
            row("DELETE", "/projects/demo/webhooks/WH-01", 400).body(json!({"confirm":true})).code("VALIDATION_ERROR"),
            row("DELETE", "/projects/demo/webhooks/%ff", 400).body(json!({"confirm":true})).code("VALIDATION_ERROR"),
            row("DELETE", "/projects/demo/webhooks/outbox", 404).body(json!({"confirm":true})).code("NOT_FOUND"),
            row("DELETE", "/projects/demo/webhooks/WH-001", 401).no_auth().body(json!({"confirm":true})).code("UNAUTHORIZED"),
            row("DELETE", "/projects/demo/webhooks/WH-001?bogus=1", 400).body(json!({"confirm":true})).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks", 200)
                .data(json!({"webhooks":[{"wh_key":"WH-001","enabled":true},{"wh_key":"WH-002","enabled":true}]})),
            row("DELETE", "/projects/demo/webhooks/WH-001", 400)
                .ctype("text/plain")
                .raw("")
                .code("VALIDATION_ERROR"),
            row("DELETE", "/projects/demo/webhooks/WH-001", 200)
                .body(json!({"confirm":true}))
                .data(json!({"wh_key":"WH-001","enabled":false,"secret_ref":"env:DELIVER_TEST_SECRET"})),
            row("GET", "/projects/demo/webhooks/outbox?status=PENDING&limit=200", 200)
                .data(json!({"outbox":[]})),
            row("GET", "/projects/demo/webhooks/outbox?status=DEAD&limit=200", 200),
            row("GET", "/projects/demo/webhooks/outbox?status=SENT", 200).data(json!({"outbox":[]})),
            row("GET", "/projects/demo/webhooks/WH-001", 404).code("NOT_FOUND"),
        ],
    )
    .await;
    // Every DEAD outbox row belongs to the disabled WH-001.
    let (status, _, dead_rows) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks/outbox?status=DEAD&limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let dead = dead_rows["data"]["outbox"].as_array().unwrap();
    assert!(!dead.is_empty());
    assert!(
        dead.iter()
            .all(|r| r["wh_key"] == "WH-001" && r["status"] == "DEAD")
    );
    // Keyed register replay.
    let req = corpus_req(&client, &base, reqwest::Method::POST, "/projects/demo/webhooks", Some(&json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"})))
        .header("idempotency-key", "wh-reg-1");
    let replayed = req.send().await.unwrap();
    assert_eq!(replayed.status().as_u16(), 200);
    assert_eq!(replayed.headers()["x-idempotent-replay"], "true");
    let replayed_body: Value = replayed.json().await.unwrap();
    assert_eq!(replayed_body["data"]["wh_key"], "WH-001");

    // -- drift (422) and REPIN_SPEC ------------------------------------------
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/demo/specs/SPEC-003/revisions", 200)
                .body(json!({"content":"Spec body three revised"}))
                .data(json!({"spec_key":"SPEC-003","rev":2,"status":"DRAFT"})),
        ],
    )
    .await;
    let (status, _, spec2) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/specs/SPEC-003?rev=2",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let copied_req = spec2["data"]["reqs"][0]["req_key"]
        .as_str()
        .unwrap()
        .to_owned();
    let replacement_ac = spec2["data"]["reqs"][0]["criteria"][0]["ac_key"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(copied_req, "REQ-006");
    assert_eq!(replacement_ac, "AC-008");
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "POST",
                "/projects/demo/specs/SPEC-003/revisions/2/reqs",
                200,
            )
            .body(json!({"req_key":"REQ-006","title":"Workflow req changed","body":"Changed body"}))
            .data(json!({"req_key":"REQ-006","spec_key":"SPEC-003","rev":2})),
        ],
    )
    .await;
    let (status, _, approved2) = corpus_call(
        &client,
        &base,
        reqwest::Method::POST,
        "/projects/demo/specs/SPEC-003/revisions/2/approve",
        Some(&json!({"confirm":true})),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(approved2["data"]["drifted_tasks"], json!(["TASK-006"]));
    let (status, _, drift_attention) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/attention?status=OPEN",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let drift_atn = drift_attention["data"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["task_key"] == "TASK-006")
        .unwrap()["attention_key"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(drift_atn, "ATN-004");
    corpus_run(
        &client,
        &base,
        vec![
            // Drift approval moved TASK-006 to NEEDS_ATTENTION, so the
            // claim state guard (core ordering: state before drift)
            // answers 409; the reachable HTTP 422 SPEC_NOT_APPROVED is
            // the plan-on-DRAFT-revision row above.
            row("POST", "/projects/demo/tasks/TASK-006/claim", 409)
                .body(json!({"agent_name":"writer"}))
                .code("INVALID_TRANSITION"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                409,
            )
            .body(json!({"decision":"APPROVE","confirm":true}))
            .code("INVALID_TRANSITION"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                400,
            )
            .body(json!({"decision":"CANCEL","confirm":true,"to_rev":2}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                400,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                400,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true,"to_rev":1,"ac_keys":["AC-008"]}))
            .code("VALIDATION_ERROR"),
            // Route-layer array validation precedes store lookup: on a
            // nonexistent attention item these are 400, not 404.
            row(
                "POST",
                "/projects/demo/attention/ATN-999/resolve",
                400,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true,"to_rev":2,"ac_keys":[]}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/attention/ATN-999/resolve",
                400,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true,"to_rev":2,"ac_keys":["AC-008","AC-008"]}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                400,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true,"to_rev":2,"ac_keys":[]}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                400,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true,"to_rev":2,"ac_keys":["AC-008","AC-008"]}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                &format!("/projects/demo/attention/{drift_atn}/resolve"),
                200,
            )
            .body(json!({"decision":"REPIN_SPEC","confirm":true,"to_rev":2,"ac_keys":["AC-008"]}))
            .data(json!({"attention_key":"ATN-004","task_key":"TASK-006","task_state":"DRAFT"})),
            row("GET", "/projects/demo/tasks/TASK-006", 200).data(
                json!({"task_key":"TASK-006","state":"DRAFT","rev":2,"spec_drift_flag":false}),
            ),
        ],
    )
    .await;

    // -- pagination over every new list (exclusive, disjoint) -----------------
    async fn collect_pages(
        client: &Client,
        base: &str,
        path: &str,
        collection: &str,
        id_field: &str,
    ) -> Vec<String> {
        let mut seen: Vec<String> = Vec::new();
        let mut cursor: Option<String> = None;
        let mut pages = 0;
        loop {
            let sep = if path.contains('?') { "&" } else { "?" };
            let page_path = match &cursor {
                Some(c) => format!("{path}{sep}limit=2&cursor={c}"),
                None => format!("{path}{sep}limit=2"),
            };
            let (status, _, page) =
                corpus_call(client, base, reqwest::Method::GET, &page_path, None).await;
            assert_eq!(status, 200, "{page_path}");
            pages += 1;
            for row in page["data"][collection].as_array().unwrap() {
                seen.push(row[id_field].as_str().unwrap().to_owned());
            }
            match page["meta"]["next_cursor"].as_str() {
                Some(next) => cursor = Some(next.to_owned()),
                None => break,
            }
            assert!(pages < 200, "paging {path} must terminate");
        }
        seen
    }
    let task_ids = collect_pages(&client, &base, "/projects/demo/tasks", "tasks", "task_key").await;
    assert_eq!(
        task_ids,
        vec![
            "TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005", "TASK-006"
        ]
    );
    let att_ids = collect_pages(
        &client,
        &base,
        "/projects/demo/tasks/TASK-001/attestations?include_voided=true",
        "attestations",
        "att_key",
    )
    .await;
    assert_eq!(att_ids, vec!["ATT-001", "ATT-002", "ATT-003"]);
    let att_active = collect_pages(
        &client,
        &base,
        "/projects/demo/tasks/TASK-001/attestations",
        "attestations",
        "att_key",
    )
    .await;
    assert_eq!(att_active, vec!["ATT-002", "ATT-003"]);
    let atn_ids = collect_pages(
        &client,
        &base,
        "/projects/demo/attention",
        "items",
        "attention_key",
    )
    .await;
    assert_eq!(atn_ids, vec!["ATN-001", "ATN-002", "ATN-003", "ATN-004"]);
    let grant_keys = collect_pages(
        &client,
        &base,
        "/projects/demo/grants",
        "grants",
        "grant_key",
    )
    .await;
    assert_eq!(grant_keys, vec!["GRT-001", "GRT-002", "GRT-003"]);
    let hook_keys = collect_pages(
        &client,
        &base,
        "/projects/demo/webhooks",
        "webhooks",
        "wh_key",
    )
    .await;
    assert_eq!(hook_keys, vec!["WH-001", "WH-002"]);
    let event_keys = collect_pages(
        &client,
        &base,
        "/projects/demo/events",
        "events",
        "event_id",
    )
    .await;
    let (status, _, ev_all) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/events?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let ev_all_ids: Vec<String> = ev_all["data"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event_id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(event_keys, ev_all_ids);
    let outbox_ids = collect_pages(
        &client,
        &base,
        "/projects/demo/webhooks/outbox",
        "outbox",
        "id",
    )
    .await;
    assert!(outbox_ids.len() >= 2);
    // Wrong-binding cursors: minted on tasks, reused elsewhere / filtered.
    let (status, _, tasks_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/tasks?limit=2",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let tasks_cursor = tasks_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    corpus_run(
        &client,
        &base,
        vec![
            row(
                "GET",
                &format!("/projects/demo/tasks?state=DELIVERED&limit=2&cursor={tasks_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            row(
                "GET",
                &format!("/projects/demo/grants?limit=2&cursor={tasks_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            row(
                "GET",
                &format!("/projects/proj-b/tasks?limit=2&cursor={tasks_cursor}"),
                400,
            )
            .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?limit=1", 200),
            row("GET", "/projects/demo/tasks?limit=200", 200),
        ],
    )
    .await;

    // -- Cursor binding for attestations, attention, webhooks and outbox: --
    // a cursor minted by another list, the same list under a different
    // filter, or a tampered cursor is a 400; the same list with the same
    // filters is a 200.
    let tamper = |cursor: &str| {
        let mut t = cursor.to_owned();
        t.replace_range(0..1, if cursor.starts_with('A') { "B" } else { "A" });
        t
    };
    let (status, _, att_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/tasks/TASK-001/attestations?include_voided=true&limit=1",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let att_cursor = att_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    let att_tampered = tamper(&att_cursor);
    let (status, _, atn_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/attention?status=RESOLVED&limit=2",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let atn_cursor = atn_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    let atn_tampered = tamper(&atn_cursor);
    let (status, _, wh_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks?limit=1",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let wh_cursor = wh_page1["meta"]["next_cursor"].as_str().unwrap().to_owned();
    let wh_tampered = tamper(&wh_cursor);
    let (status, _, outbox_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks/outbox?limit=2",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let outbox_cursor = outbox_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    let outbox_tampered = tamper(&outbox_cursor);
    let (status, _, outbox_dead_page1) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks/outbox?status=DEAD&limit=1",
        None,
    )
    .await;
    assert_eq!(status, 200);
    let outbox_dead_cursor = outbox_dead_page1["meta"]["next_cursor"]
        .as_str()
        .unwrap()
        .to_owned();
    let outbox_dead_tampered = tamper(&outbox_dead_cursor);
    corpus_run(
        &client,
        &base,
        vec![
            // Attestations: another list, a different filter, tampered, valid.
            row("GET", &format!("/projects/demo/grants?limit=1&cursor={att_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/tasks?limit=1&cursor={att_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/tasks/TASK-001/attestations?include_voided=false&limit=1&cursor={att_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/tasks/TASK-001/attestations?limit=1&cursor={att_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/tasks/TASK-001/attestations?include_voided=true&limit=1&cursor={att_tampered}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/tasks/TASK-001/attestations?include_voided=true&limit=1&cursor={att_cursor}"), 200),
            // Attention: another list, OPEN vs RESOLVED, tampered, valid.
            row("GET", &format!("/projects/demo/tasks?limit=1&cursor={atn_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/attention?status=OPEN&limit=2&cursor={atn_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/attention?limit=2&cursor={atn_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/attention?status=RESOLVED&limit=2&cursor={atn_tampered}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/attention?status=RESOLVED&limit=2&cursor={atn_cursor}"), 200),
            // Webhook list: another list, tampered, valid.
            row("GET", &format!("/projects/demo/webhooks/outbox?limit=1&cursor={wh_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/tasks?limit=1&cursor={wh_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks?limit=1&cursor={wh_tampered}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks?limit=1&cursor={wh_cursor}"), 200),
            // Outbox (unfiltered): another list, a status filter, tampered, valid.
            row("GET", &format!("/projects/demo/webhooks?limit=2&cursor={outbox_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?status=PENDING&limit=2&cursor={outbox_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?status=DEAD&limit=2&cursor={outbox_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?limit=2&cursor={outbox_tampered}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?limit=2&cursor={outbox_cursor}"), 200),
            // Outbox (status filter): changed filter, tampered, valid.
            row("GET", &format!("/projects/demo/webhooks/outbox?status=PENDING&limit=1&cursor={outbox_dead_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?limit=1&cursor={outbox_dead_cursor}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?status=DEAD&limit=1&cursor={outbox_dead_tampered}"), 400).code("VALIDATION_ERROR"),
            row("GET", &format!("/projects/demo/webhooks/outbox?status=DEAD&limit=1&cursor={outbox_dead_cursor}"), 200),
        ],
    )
    .await;

    // -- HTTP reads equal direct store reads ----------------------------------
    let (status, _, http_task) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/tasks/TASK-001",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        http_task["data"],
        store.show_task("demo", "TASK-001").unwrap()
    );
    let direct_tasks = store
        .list_tasks("demo", None, None, None, Some(200), None)
        .unwrap();
    let (status, _, http_tasks) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/tasks?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_tasks["data"], direct_tasks["data"]);
    assert_eq!(http_tasks["meta"], direct_tasks["meta"]);
    let direct_atts = store
        .list_attestations("demo", "TASK-001", true, Some(200), None)
        .unwrap();
    let (status, _, http_atts) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/tasks/TASK-001/attestations?include_voided=true&limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_atts["data"], direct_atts["data"]);
    assert_eq!(http_atts["meta"], direct_atts["meta"]);
    let direct_atn = store.list_attention("demo", None, Some(200), None).unwrap();
    let (status, _, http_atn) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/attention?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_atn["data"], direct_atn["data"]);
    assert_eq!(http_atn["meta"], direct_atn["meta"]);
    let (status, _, http_atn_detail) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/attention/ATN-003",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        http_atn_detail["data"],
        store.show_attention("demo", "ATN-003").unwrap()
    );
    let direct_grants = store.list_grants("demo", None, Some(200), None).unwrap();
    let (status, _, http_grants) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/grants?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_grants["data"], direct_grants["data"]);
    assert_eq!(http_grants["meta"], direct_grants["meta"]);
    let (status, _, http_grant) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/grants/GRT-001",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(
        http_grant["data"],
        store.show_grant("demo", "GRT-001").unwrap()
    );
    let direct_events = store.list_events("demo", None, Some(200), None).unwrap();
    assert_eq!(ev_all["data"], direct_events["data"]);
    assert_eq!(ev_all["meta"], direct_events["meta"]);
    let direct_hooks = store.list_webhooks("demo", 200, None).unwrap();
    let (status, _, http_hooks) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_hooks["data"], direct_hooks["data"]);
    assert_eq!(http_hooks["meta"], direct_hooks["meta"]);
    let direct_outbox = store.list_outbox("demo", None, 200, None).unwrap();
    let (status, _, http_outbox) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/demo/webhooks/outbox?limit=200",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(http_outbox["data"], direct_outbox["data"]);
    assert_eq!(http_outbox["meta"], direct_outbox["meta"]);

    // -- Generic unknown-query table: one valid-shaped request per route --
    // in the 03 \u00a73 inventory, each with `?bogus=1`, must be a 400
    // VALIDATION_ERROR. A future handler that forgets `ensure_only`
    // fails here (and per-handler rows above pin the nine
    // handlers individually). All probes are shaped so that, without
    // the unknown-query check, the handler would answer something
    // other than this 400, and none of them changes state with it.
    let before_bogus_table = counters(&reader);
    let bogus_table: Vec<(&'static str, String, Option<Value>)> = vec![
        ("GET", "/doctor?bogus=1".to_owned(), None),
        ("GET", "/projects?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects?bogus=1".to_owned(),
            Some(json!({"slug":"bogus-table-proj","name":"Bogus Table"})),
        ),
        ("GET", "/projects/demo?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects/proj-b/archive?bogus=1".to_owned(),
            Some(json!({"confirm":false})),
        ),
        ("GET", "/projects/demo/refs?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects/demo/refs?bogus=1".to_owned(),
            Some(json!({"title":"Bogus Table Ref","version":"1","sha256":A64})),
        ),
        (
            "GET",
            "/projects/demo/refs/REF-001?bogus=1".to_owned(),
            None,
        ),
        ("GET", "/projects/demo/specs?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects/demo/specs?bogus=1".to_owned(),
            Some(json!({"title":"Bogus Table Spec","content":"Bogus table content"})),
        ),
        (
            "GET",
            "/projects/demo/specs/SPEC-001?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/specs/SPEC-001/revisions?bogus=1".to_owned(),
            Some(json!({"content":"Bogus table draft"})),
        ),
        (
            "POST",
            "/projects/demo/specs/SPEC-001/revisions/2/approve?bogus=1".to_owned(),
            Some(json!({"confirm":false})),
        ),
        (
            "POST",
            "/projects/demo/specs/SPEC-001/revisions/2/reqs?bogus=1".to_owned(),
            Some(json!({"title":"Bogus table req","body":"Bogus table body"})),
        ),
        (
            "DELETE",
            "/projects/demo/specs/SPEC-001/revisions/2/reqs/REQ-004?bogus=1".to_owned(),
            Some(json!({"confirm":false})),
        ),
        (
            "PUT",
            "/projects/demo/reqs/REQ-004/criteria?bogus=1".to_owned(),
            Some(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]})),
        ),
        ("GET", "/projects/demo/tasks?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects/demo/tasks?bogus=1".to_owned(),
            Some(
                json!({"spec_key":"SPEC-003","rev":1,"tasks":[{"title":"Bogus table task","risk":"low","ac_keys":["AC-005"]}]}),
            ),
        ),
        (
            "POST",
            "/projects/demo/tasks/dispatch?bogus=1".to_owned(),
            Some(json!({"task_keys":["TASK-006"]})),
        ),
        (
            "GET",
            "/projects/demo/tasks/TASK-001?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-001/ready?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-001/claim?bogus=1".to_owned(),
            Some(json!({"agent_name":"writer"})),
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-001/artifact?bogus=1".to_owned(),
            Some(json!({"artifact_uri":"https://example.invalid/build/9","artifact_hash":A64})),
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-005/ambiguity?bogus=1".to_owned(),
            Some(json!({"reason":"unclear requirement"})),
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-001/evaluate?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-005/cancel?bogus=1".to_owned(),
            Some(json!({"reason":"stop","confirm":false})),
        ),
        (
            "GET",
            "/projects/demo/tasks/TASK-001/attestations?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/tasks/TASK-001/attestations?bogus=1".to_owned(),
            Some(json!({"ac_key":"AC-005","artifact_hash":A64,"status":"PASS"})),
        ),
        ("GET", "/projects/demo/attention?bogus=1".to_owned(), None),
        (
            "GET",
            "/projects/demo/attention/ATN-001?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/attention/ATN-001/resolve?bogus=1".to_owned(),
            Some(json!({"decision":"APPROVE","confirm":false})),
        ),
        ("GET", "/projects/demo/grants?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects/demo/grants/verify?bogus=1".to_owned(),
            Some(json!({})),
        ),
        (
            "GET",
            "/projects/demo/grants/GRT-001?bogus=1".to_owned(),
            None,
        ),
        ("GET", "/projects/demo/events?bogus=1".to_owned(), None),
        (
            "GET",
            "/projects/demo/export/markdown?bogus=1".to_owned(),
            None,
        ),
        ("GET", "/projects/demo/webhooks?bogus=1".to_owned(), None),
        (
            "POST",
            "/projects/demo/webhooks?bogus=1".to_owned(),
            Some(
                json!({"url":"https://example.invalid/hook","events":["*"],"secret_ref":"env:DELIVER_TEST_SECRET"}),
            ),
        ),
        (
            "GET",
            "/projects/demo/webhooks/outbox?bogus=1".to_owned(),
            None,
        ),
        (
            "POST",
            "/projects/demo/webhooks/flush?bogus=1".to_owned(),
            Some(json!({})),
        ),
        (
            "DELETE",
            "/projects/demo/webhooks/WH-002?bogus=1".to_owned(),
            Some(json!({"confirm":false})),
        ),
    ];
    let bogus_rows: Vec<Row> = bogus_table
        .into_iter()
        .map(|(method, path, body)| {
            let r = row(method, &path, 400).code("VALIDATION_ERROR");
            match body {
                Some(value) => r.body(value),
                None => r,
            }
        })
        .collect();
    corpus_run(&client, &base, bogus_rows).await;
    assert_eq!(
        counters(&reader),
        before_bogus_table,
        "bogus table changes no state"
    );

    // -- Whole-route inventory (03 \u00a73): every (method, template) present,
    // and no extras. Technique: probe each route with a malformed key
    // or an unknown query/body field, which only a matched handler can
    // answer 400/403 (the router fallback is always the 404 NOT_FOUND
    // envelope); success probes answer 200. Extra-candidate probes
    // assert the fallback 404. All probes are non-mutating.
    corpus_run(
        &client,
        &base,
        vec![
            row("GET", "/health", 200).data(json!({"ok":true})),
            row("GET", "/doctor?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/%ff", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/proj-b/archive", 403)
                .body(json!({}))
                .code("CONFIRM_REQUIRED"),
            row("GET", "/projects/demo/refs?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/refs", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/refs/REF-01", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/specs/SPEC-01", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/specs/SPEC-999/revisions", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-003/revisions/%ff/approve",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row(
                "POST",
                "/projects/demo/specs/SPEC-003/revisions/abc/reqs",
                400,
            )
            .body(json!({"title":"t","body":"b"}))
            .code("VALIDATION_ERROR"),
            row(
                "DELETE",
                "/projects/demo/specs/SPEC-003/revisions/2/reqs/%ff",
                400,
            )
            .body(json!({"confirm":true}))
            .code("VALIDATION_ERROR"),
            row("PUT", "/projects/demo/reqs/REQ-01/criteria", 400)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks", 400)
                .body(json!({"tasks":[]}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-01", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/ready", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/dispatch", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/claim", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/artifact", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/ambiguity", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/evaluate", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/cancel", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/tasks/TASK-01/attestations", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/tasks/TASK-01/attestations", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/attention/ATN-01", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/attention/ATN-01/resolve", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/grants/GRT-01", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/grants/verify", 400)
                .body(json!({"grant_key":"GRT-01"}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/events?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/export/markdown?bogus=1", 400).code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("DELETE", "/projects/demo/webhooks/WH-01", 400)
                .body(json!({}))
                .code("VALIDATION_ERROR"),
            row("GET", "/projects/demo/webhooks/outbox?bogus=1", 400).code("VALIDATION_ERROR"),
            row("POST", "/projects/demo/webhooks/flush", 400)
                .body(json!({"retry_dead":"x"}))
                .code("VALIDATION_ERROR"),
            // Extras that must stay fallback 404s: no GET
            // single-webhook route, no SSE global stream,
            // no SPA/assets, no invented sub-routes.
            row("GET", "/projects/demo/webhooks/WH-002", 404).code("NOT_FOUND"),
            row("GET", "/events?project=demo", 404).code("NOT_FOUND"),
            row("GET", "/", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/tasks/TASK-001/bogus", 404).code("NOT_FOUND"),
            row("GET", "/projects/demo/attention/ATN-001/bogus", 404).code("NOT_FOUND"),
            row("PUT", "/projects/demo/tasks", 404)
                .body(json!({}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/grants/GRT-001", 404)
                .body(json!({}))
                .code("NOT_FOUND"),
            row("GET", "/projects/demo/export", 404).code("NOT_FOUND"),
        ],
    )
    .await;
    // HEAD is never a listed method.
    for p in [
        "/projects/demo/tasks",
        "/projects/demo/tasks/TASK-001",
        "/projects/demo/attention",
        "/projects/demo/grants",
        "/projects/demo/grants/GRT-001",
        "/projects/demo/events",
        "/projects/demo/export/markdown",
        "/projects/demo/webhooks",
        "/projects/demo/webhooks/outbox",
    ] {
        head_error(
            client.head(format!("{base}{p}")).bearer_auth(TOKEN),
            404,
            "NOT_FOUND",
        )
        .await;
    }
    server.abort();

    // -- Default limit 50 on an isolated store (no token configured) ---------
    let dir2 = tempfile::tempdir().unwrap();
    let store2 = Arc::new(Store::open(dir2.path().join("many.db")).unwrap());
    let audit = Audit {
        actor: "local",
        source: ActorSource::Http,
        key: None,
    };
    for i in 1..=55 {
        store2
            .create_project(audit, &format!("many-{i:02}"), "Many", None)
            .unwrap();
    }
    let (base2, server2) = corpus_spawn(store2, None).await;
    let plain = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let res = plain.get(format!("{base2}/projects")).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let page: Value = res.json().await.unwrap();
    assert_eq!(page["data"]["projects"].as_array().unwrap().len(), 50);
    assert!(page["meta"]["next_cursor"].as_str().is_some());
    let res = plain
        .get(format!("{base2}/projects?limit=200"))
        .send()
        .await
        .unwrap();
    let page: Value = res.json().await.unwrap();
    assert_eq!(page["data"]["projects"].as_array().unwrap().len(), 55);
    assert_eq!(page["meta"]["next_cursor"], Value::Null);
    let res = plain
        .get(format!("{base2}/projects?limit=1"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    head_error(plain.head(format!("{base2}/projects")), 404, "NOT_FOUND").await;
    head_error(plain.head(format!("{base2}/health")), 404, "NOT_FOUND").await;
    server2.abort();
}

// ---------------------------------------------------------------------------
// Busy contention: parallel writes must
// serialize through the server's Busy retry, never surface a 500.
// A barrier releases every competing request together; assertions are
// on counts, never on order, so the test cannot flake on scheduling.
// ---------------------------------------------------------------------------
#[tokio::test(flavor = "current_thread")]
async fn ac_dlv_019_busy_contention() {
    timeout(Duration::from_secs(60), busy_contention_phases())
        .await
        .unwrap();
}

async fn busy_contention_phases() {
    let _busy_log_guard = tracing::subscriber::set_default(
        tracing_subscriber::fmt::Subscriber::builder()
            .with_writer(std::io::sink)
            .with_max_level(tracing::Level::INFO)
            .finish(),
    );
    const A64: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("busy.db");
    let store = Arc::new(Store::open(&path).unwrap());
    let reader = Connection::open(&path).unwrap();
    let (base, server) = corpus_spawn(store.clone(), Some(TOKEN)).await;
    // Fresh approved spec with AC-001 (SPEC) and AC-002 (DETERMINISTIC).
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects", 200).body(json!({"slug":"busy-proj","name":"Busy Project"})),
            row("POST", "/projects/busy-proj/specs", 200)
                .body(json!({"title":"Busy Spec","content":"Busy spec body"}))
                .data(json!({"spec_key":"SPEC-001","rev":1})),
            row(
                "POST",
                "/projects/busy-proj/specs/SPEC-001/revisions/1/reqs",
                200,
            )
            .body(json!({"title":"Busy req","body":"Do busy work"})),
            row("PUT", "/projects/busy-proj/reqs/REQ-001/criteria", 200)
                .body(json!({"mode":"append","criteria":[
                    {"kind":"SPEC","description":"spec gate"},
                    {"kind":"DETERMINISTIC","description":"det gate"}]}))
                .data(json!({"ac_keys":["AC-001","AC-002"]})),
            row(
                "POST",
                "/projects/busy-proj/specs/SPEC-001/revisions/1/approve",
                200,
            )
            .body(json!({"confirm":true})),
        ],
    )
    .await;
    let busy_count = |sql: &str| -> i64 { reader.query_row(sql, [], |r| r.get(0)).unwrap() };
    let tasks_sql = "SELECT count(*) FROM tasks t JOIN projects p ON p.id=t.project_id WHERE p.slug='busy-proj'";
    let created_sql = "SELECT count(*) FROM events e JOIN projects p ON p.id=e.project_id WHERE p.slug='busy-proj' AND e.type='task.created'";
    // Spawn `n` identical-shaped requests behind one barrier and collect
    // (status, replay_header, body) for each, in spawn order.
    async fn race(
        client: &Client,
        base: &str,
        n: usize,
        make: impl Fn(
            usize,
            &Client,
            &str,
            std::sync::Arc<tokio::sync::Barrier>,
        ) -> tokio::task::JoinHandle<(u16, bool, Value)>,
    ) -> Vec<(u16, bool, Value)> {
        let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(n));
        let mut handles = Vec::new();
        for i in 0..n {
            handles.push(make(i, client, base, barrier.clone()));
        }
        let mut out = Vec::new();
        for h in handles {
            out.push(h.await.unwrap());
        }
        out
    }
    // (b) 8 parallel identical batch creates, one Idempotency-Key: all
    // 200, exactly one original, seven replays, one created effect.
    let plan_body = json!({"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Parallel batch","risk":"low","ac_keys":["AC-001","AC-002"]}]});
    let results = race(&client, &base, 8, |i, client, base, barrier| {
        let _ = i;
        let client = client.clone();
        let base = base.to_owned();
        let body = plan_body.clone();
        tokio::spawn(async move {
            barrier.wait().await;
            let res = corpus_req(
                &client,
                &base,
                reqwest::Method::POST,
                "/projects/busy-proj/tasks",
                Some(&body),
            )
            .header("idempotency-key", "busy-plan-1")
            .send()
            .await
            .unwrap();
            let status = res.status().as_u16();
            let replayed = res.headers().get("x-idempotent-replay").is_some();
            let value: Value = res.json().await.unwrap();
            (status, replayed, value)
        })
    })
    .await;
    assert!(
        results.iter().all(|(s, _, _)| *s == 200),
        "batch race: {results:?}"
    );
    assert_eq!(
        results.iter().filter(|(_, r, _)| !*r).count(),
        1,
        "exactly one original batch create"
    );
    assert_eq!(
        results.iter().filter(|(_, r, _)| *r).count(),
        7,
        "seven replays"
    );
    for (_, _, body) in &results {
        assert_eq!(
            body["data"],
            json!({"task_keys":["TASK-001"],"state":"DRAFT"})
        );
    }
    assert_eq!(busy_count(tasks_sql), 1, "exactly one task created");
    assert_eq!(
        busy_count(created_sql),
        1,
        "exactly one task.created effect"
    );
    // Ready + dispatch TASK-001 for the claim race.
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/busy-proj/tasks/TASK-001/ready", 200),
            row("POST", "/projects/busy-proj/tasks/dispatch", 200)
                .body(json!({"task_keys":["TASK-001"]})),
        ],
    )
    .await;
    let claimed_sql = "SELECT count(*) FROM events e JOIN projects p ON p.id=e.project_id WHERE p.slug='busy-proj' AND e.type='task.claimed' AND e.entity_key='TASK-001'";
    // (a) 8 parallel claims, separate Idempotency-Keys: one 200, seven
    // 409 CONFLICT, zero 500, one claim event, task claimed once.
    let results = race(&client, &base, 8, |i, client, base, barrier| {
        let client = client.clone();
        let base = base.to_owned();
        tokio::spawn(async move {
            barrier.wait().await;
            let res = corpus_req(
                &client,
                &base,
                reqwest::Method::POST,
                "/projects/busy-proj/tasks/TASK-001/claim",
                Some(&json!({"agent_name":"writer"})),
            )
            .header("idempotency-key", format!("busy-claim-{i}"))
            .send()
            .await
            .unwrap();
            let status = res.status().as_u16();
            let replayed = res.headers().get("x-idempotent-replay").is_some();
            let value: Value = res.json().await.unwrap();
            (status, replayed, value)
        })
    })
    .await;
    let statuses: Vec<u16> = results.iter().map(|(s, _, _)| *s).collect();
    assert_eq!(
        statuses.iter().filter(|s| **s == 200).count(),
        1,
        "one claim wins: {statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 409).count(),
        7,
        "seven claims conflict: {statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 500).count(),
        0,
        "no claim may 500: {statuses:?}"
    );
    for (status, _, body) in &results {
        if *status == 409 {
            assert_eq!(body["error"]["code"], "CONFLICT");
        }
    }
    assert_eq!(busy_count(claimed_sql), 1, "exactly one claim event");
    let (status, _, shown) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/busy-proj/tasks/TASK-001",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(shown["data"]["state"], "IN_PROGRESS");
    // Second task for the unkeyed claim race.
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/busy-proj/tasks", 200)
                .body(json!({"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Second claim","risk":"low","ac_keys":["AC-001","AC-002"]}]}))
                .data(json!({"task_keys":["TASK-002"]})),
            row("POST", "/projects/busy-proj/tasks/TASK-002/ready", 200),
            row("POST", "/projects/busy-proj/tasks/dispatch", 200)
                .body(json!({"task_keys":["TASK-002"]})),
        ],
    )
    .await;
    let claimed2_sql = "SELECT count(*) FROM events e JOIN projects p ON p.id=e.project_id WHERE p.slug='busy-proj' AND e.type='task.claimed' AND e.entity_key='TASK-002'";
    // (a) variant without Idempotency-Keys: same outcome.
    let results = race(&client, &base, 8, |_i, client, base, barrier| {
        let client = client.clone();
        let base = base.to_owned();
        tokio::spawn(async move {
            barrier.wait().await;
            let res = corpus_req(
                &client,
                &base,
                reqwest::Method::POST,
                "/projects/busy-proj/tasks/TASK-002/claim",
                Some(&json!({"agent_name":"writer"})),
            )
            .send()
            .await
            .unwrap();
            let status = res.status().as_u16();
            let replayed = res.headers().get("x-idempotent-replay").is_some();
            let value: Value = res.json().await.unwrap();
            (status, replayed, value)
        })
    })
    .await;
    let statuses: Vec<u16> = results.iter().map(|(s, _, _)| *s).collect();
    assert_eq!(
        statuses.iter().filter(|s| **s == 200).count(),
        1,
        "one unkeyed claim wins: {statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 409).count(),
        7,
        "seven unkeyed claims conflict: {statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 500).count(),
        0,
        "no unkeyed claim may 500: {statuses:?}"
    );
    assert_eq!(
        busy_count(claimed2_sql),
        1,
        "exactly one claim event for TASK-002"
    );
    // (c) parallel attest/evaluate on TASK-002: submit, attest AC-001,
    // then race the completing attest against explicit evaluates.
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/busy-proj/tasks/TASK-002/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/busy/1","artifact_hash":A64})),
            row(
                "POST",
                "/projects/busy-proj/tasks/TASK-002/attestations",
                200,
            )
            .body(json!({"ac_key":"AC-001","artifact_hash":A64,"status":"PASS"})),
        ],
    )
    .await;
    // Race the completing attest on its own: one wins, three 409.
    let attest_results = race(&client, &base, 4, |_i, client, base, barrier| {
        let client = client.clone();
        let base = base.to_owned();
        tokio::spawn(async move {
            barrier.wait().await;
            let res = corpus_req(
                &client,
                &base,
                reqwest::Method::POST,
                "/projects/busy-proj/tasks/TASK-002/attestations",
                Some(&json!({"ac_key":"AC-002","artifact_hash":A64,"status":"PASS"})),
            )
            .send()
            .await
            .unwrap();
            let status = res.status().as_u16();
            let replayed = res.headers().get("x-idempotent-replay").is_some();
            let value: Value = res.json().await.unwrap();
            (status, replayed, value)
        })
    })
    .await;
    let attest_statuses: Vec<u16> = attest_results.iter().map(|(s, _, _)| *s).collect();
    assert_eq!(
        attest_statuses.iter().filter(|s| **s == 200).count(),
        1,
        "one completing attest wins: {attest_statuses:?}"
    );
    assert_eq!(
        attest_statuses.iter().filter(|s| **s == 409).count(),
        3,
        "three attests conflict: {attest_statuses:?}"
    );
    assert_eq!(
        attest_statuses.iter().filter(|s| **s == 500).count(),
        0,
        "no attest may 500: {attest_statuses:?}"
    );
    let (status, _, shown) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/busy-proj/tasks/TASK-002",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(shown["data"]["state"], "DELIVERED");
    // Race explicit evaluates on a submitted task with no receipts:
    // the first triages it, the rest conflict, none may 500.
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/busy-proj/tasks", 200)
                .body(json!({"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Evaluate race","risk":"low","ac_keys":["AC-001"]}]}))
                .data(json!({"task_keys":["TASK-003"]})),
            row("POST", "/projects/busy-proj/tasks/TASK-003/ready", 200),
            row("POST", "/projects/busy-proj/tasks/dispatch", 200)
                .body(json!({"task_keys":["TASK-003"]})),
            row("POST", "/projects/busy-proj/tasks/TASK-003/claim", 200)
                .body(json!({"agent_name":"writer"})),
            row("POST", "/projects/busy-proj/tasks/TASK-003/artifact", 200)
                .body(json!({"artifact_uri":"https://example.invalid/busy/2","artifact_hash":A64})),
        ],
    )
    .await;
    let evaluate_results = race(&client, &base, 4, |_i, client, base, barrier| {
        let client = client.clone();
        let base = base.to_owned();
        tokio::spawn(async move {
            barrier.wait().await;
            let res = corpus_req(
                &client,
                &base,
                reqwest::Method::POST,
                "/projects/busy-proj/tasks/TASK-003/evaluate",
                None,
            )
            .send()
            .await
            .unwrap();
            let status = res.status().as_u16();
            let replayed = res.headers().get("x-idempotent-replay").is_some();
            let value: Value = res.json().await.unwrap();
            (status, replayed, value)
        })
    })
    .await;
    let evaluate_statuses: Vec<u16> = evaluate_results.iter().map(|(s, _, _)| *s).collect();
    assert_eq!(
        evaluate_statuses.iter().filter(|s| **s == 500).count(),
        0,
        "no evaluate may 500: {evaluate_statuses:?}"
    );
    assert!(
        evaluate_statuses.iter().all(|s| *s == 200 || *s == 409),
        "evaluate race statuses: {evaluate_statuses:?}"
    );
    assert_eq!(
        evaluate_statuses.iter().filter(|s| **s == 200).count(),
        1,
        "one evaluate wins: {evaluate_statuses:?}"
    );
    // (c) parallel attention resolve: flag ambiguity on a third task,
    // then race eight resolves: one wins, seven 409, zero 500.
    corpus_run(
        &client,
        &base,
        vec![
            row("POST", "/projects/busy-proj/tasks", 200)
                .body(json!({"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"Attention race","risk":"low","ac_keys":["AC-001"]}]}))
                .data(json!({"task_keys":["TASK-004"]})),
            row("POST", "/projects/busy-proj/tasks/TASK-004/ready", 200),
            row("POST", "/projects/busy-proj/tasks/dispatch", 200)
                .body(json!({"task_keys":["TASK-004"]})),
            row("POST", "/projects/busy-proj/tasks/TASK-004/claim", 200)
                .body(json!({"agent_name":"writer"})),
            row("POST", "/projects/busy-proj/tasks/TASK-004/ambiguity", 200)
                .body(json!({"reason":"busy ambiguity"}))
                .data(json!({"task_key":"TASK-004","state":"NEEDS_ATTENTION","attention_key":"ATN-002"})),
        ],
    )
    .await;
    let results = race(&client, &base, 8, |_i, client, base, barrier| {
        let client = client.clone();
        let base = base.to_owned();
        tokio::spawn(async move {
            barrier.wait().await;
            let res = corpus_req(
                &client,
                &base,
                reqwest::Method::POST,
                "/projects/busy-proj/attention/ATN-002/resolve",
                Some(&json!({"decision":"REQUEST_REVISION","confirm":true})),
            )
            .send()
            .await
            .unwrap();
            let status = res.status().as_u16();
            let replayed = res.headers().get("x-idempotent-replay").is_some();
            let value: Value = res.json().await.unwrap();
            (status, replayed, value)
        })
    })
    .await;
    let statuses: Vec<u16> = results.iter().map(|(s, _, _)| *s).collect();
    assert_eq!(
        statuses.iter().filter(|s| **s == 200).count(),
        1,
        "one resolve wins: {statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 409).count(),
        7,
        "seven resolves conflict: {statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 500).count(),
        0,
        "no resolve may 500: {statuses:?}"
    );
    let (status, _, shown) = corpus_call(
        &client,
        &base,
        reqwest::Method::GET,
        "/projects/busy-proj/attention/ATN-002",
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(shown["data"]["status"], "RESOLVED");
    server.abort();
}

#[tokio::test]
async fn a3_file() {
    use reqwest::Method;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file.db");
    let s = Arc::new(Store::open(&path).unwrap());
    let audit = Audit {
        actor: "client",
        source: ActorSource::Http,
        key: None,
    };
    s.create_project(audit, "one", "One", None).unwrap();
    s.create_spec(audit, "one", "Proof", "Intent").unwrap();
    s.upsert_requirement(audit, "one", "SPEC-001", 1, None, "R", "B", None)
        .unwrap();
    s.set_criteria(
        audit,
        "one",
        "REQ-001",
        "append",
        &[json!({"kind":"SPEC","description":"spec"})],
    )
    .unwrap();
    s.approve_spec(audit, "one", "SPEC-001", 1, true, None)
        .unwrap();
    s.plan_tasks(
        audit,
        "one",
        "SPEC-001",
        1,
        &[json!({"title":"Copy","risk":"low","ac_keys":["AC-001"]})],
    )
    .unwrap();
    s.ready_task(audit, "one", "TASK-001").unwrap();
    s.dispatch_tasks(audit, "one", &["TASK-001"]).unwrap();
    s.claim_task(audit, "one", "TASK-001", None).unwrap();
    let (base, server) = corpus_spawn(s, Some(TOKEN)).await;
    let client = Client::builder().no_proxy().build().unwrap();
    let task = "/projects/one/tasks/TASK-001";
    let get = |suffix: &str| {
        corpus_req(
            &client,
            &base,
            Method::GET,
            &format!("{task}{suffix}"),
            None,
        )
    };
    let submit = |value: &Value| {
        corpus_req(
            &client,
            &base,
            Method::POST,
            &format!("{task}/artifact"),
            Some(value),
        )
    };
    let hash = |text: &str| deliver_core::canonical::sha256_hex(text.as_bytes()).to_string();
    let text = "\u{feff}<script>\r\né\n";
    let h = hash(text);
    let mut body = json!({"artifact_uri":"out/a%2EHTML?x","artifact_hash":h,"summary":"one"});
    assert_eq!(
        check(get(""), 200).await["data"].get("file"),
        Some(&Value::Null)
    );
    error(
        client.get(format!("{base}{task}/file")),
        401,
        "UNAUTHORIZED",
    )
    .await;
    for query in [
        "?bad=1",
        "?artifact_hash=bad",
        &format!("?artifact_hash={h}&artifact_hash={h}"),
    ] {
        error(get(&format!("/file{query}")), 400, "VALIDATION_ERROR").await;
    }
    for (suffix, status) in [
        ("/file".to_owned(), 404),
        (format!("/file?artifact_hash={h}"), 409),
    ] {
        let res = get(&suffix).send().await.unwrap();
        assert_eq!(res.status(), status);
        assert_eq!(res.headers()["x-content-type-options"], "nosniff");
        assert_eq!(res.headers()["cache-control"], "no-store");
    }
    let stale = check(get(&format!("/file?artifact_hash={h}")), 409).await;
    assert_eq!(stale["error"]["code"], "ARTIFACT_HASH_MISMATCH");
    assert!(stale["error"].get("details").is_none());
    error(get("/file"), 404, "NOT_FOUND").await;
    check(submit(&body).header("idempotency-key", "first"), 200).await;
    body["artifact_text"] = Value::Null;
    checked(submit(&body).header("idempotency-key", "first"), 200, true).await;
    assert_eq!(check(get(""), 200).await["data"]["file"]["has_copy"], false);
    for bad in ["a\0".to_owned(), "é".repeat(131073)] {
        body["artifact_text"] = json!(bad);
        assert_eq!(
            check(submit(&body), 400).await["error"]["details"],
            json!({"field":"artifact_text","limit_bytes":262144})
        );
    }
    body["artifact_text"] = json!("\u{1}".repeat(262144));
    assert!(
        check(submit(&body), 400).await["error"]
            .get("details")
            .is_none()
    );
    body["artifact_text"] = json!("bad");
    assert_eq!(
        check(submit(&body).header("idempotency-key", "first"), 409).await["error"]["details"],
        json!({"field":"artifact_text","expected":h,"received":hash("bad")})
    );
    body["artifact_text"] = json!(text);
    error(
        submit(&body).header("idempotency-key", "first"),
        409,
        "IDEMPOTENCY_CONFLICT",
    )
    .await;
    check(submit(&body), 200).await;
    let detail = check(get(""), 200).await;
    let file = &detail["data"]["file"];
    assert!(file["submitted_at"].is_string());
    assert_eq!(
        file,
        &json!({"has_copy":true,"lines":2,"submitted_at":file["submitted_at"],"summary":"one","media_type":"text/html","size_bytes":text.len()})
    );
    let res = get(&format!("/file?artifact_hash={h}"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    for (k, v) in [
        ("content-type", "text/plain; charset=utf-8"),
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("x-deliver-artifact-hash", &h),
        ("x-deliver-content-hash", &h),
    ] {
        assert_eq!(res.headers()[k], v);
    }
    assert_eq!(res.bytes().await.unwrap().as_ref(), text.as_bytes());
    Connection::open(&path)
        .unwrap()
        .execute_batch(
            "DROP TRIGGER artifact_copies_no_UPDATE; UPDATE artifact_copies SET content='changed'",
        )
        .unwrap();
    let res = get("/file").send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["x-deliver-content-hash"], hash("changed"));
    assert_eq!(res.headers()["x-deliver-artifact-hash"], h);
    let (_, _, refused) = corpus_call(
        &client,
        &base,
        Method::POST,
        &format!("{task}/attestations"),
        Some(&json!({"artifact_hash":h,"ac_key":"AC-001","status":"PASS"})),
    )
    .await;
    assert_eq!(
        refused["error"]["details"],
        json!({"field":"stored_copy","expected":h,"received":hash("changed")})
    );
    server.abort();
}

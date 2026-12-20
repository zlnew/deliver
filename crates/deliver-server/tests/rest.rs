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
// AC-DLV-019 (TASK-018 Phase A): REST route corpus over a real listener.
// Route-independent helpers live in this support section; rows are appended
// here by later phases without touching the runner.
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
    let router = boundary_router(config, api_router(AppState { store }));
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
            row("POST", "/projects/demo/specs/SPEC-001/revisions/99/reqs", 404)
                .body(json!({"title":"Charge req","body":"Charge the card"}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 404)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-999"]}))
                .code("NOT_FOUND"),
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/reqs", 400)
                .body(json!({"title":"Charge req","body":"Charge the card","ref_keys":["REF-01"]}))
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
            row("PUT", "/projects/demo/reqs/REQ-999/criteria", 404)
                .body(json!({"mode":"append","criteria":[{"kind":"SPEC","description":"x"}]}))
                .code("NOT_FOUND"),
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
            row("POST", "/projects/demo/specs/SPEC-001/revisions/1/approve", 200)
                .hdr("idempotency-key", "approve-1")
                .body(json!({"confirm":true,"note":"approved"}))
                .data(json!({"spec_key":"SPEC-001","rev":1,"status":"APPROVED","drifted_tasks":[]})),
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
                "spec_key":"SPEC-001","rev":1,"status":"APPROVED","content":"Spec body one"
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

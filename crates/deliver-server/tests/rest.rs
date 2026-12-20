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

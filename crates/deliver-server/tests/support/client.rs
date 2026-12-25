use crate::client::{Args, Client, ClientConfig, ClientError, Operation::*, Reply, Source};
use axum::{
    Json, Router,
    body::{Body, Bytes},
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::TcpListener,
    time::{sleep, timeout},
};

const TOKEN: &str = "test-token-0000";
fn config(base_url: String) -> ClientConfig {
    ClientConfig {
        base_url,
        token: Some(TOKEN.into()),
        actor: Some("runner".into()),
        source: Source::Mcp,
        timeout: Duration::from_secs(3),
    }
}

#[test]
fn exit_codes_and_redaction() {
    for (code, want) in [
        ("VALIDATION_ERROR", 2),
        ("UNAUTHORIZED", 3),
        ("CONFIRM_REQUIRED", 4),
        ("NOT_FOUND", 5),
        ("TAKEN_BY_OTHER", 6),
        ("TIME_IS_UP", 6),
        ("ANSWER_NOT_ALLOWED", 6),
        ("CONFLICT", 6),
        ("INVALID_TRANSITION", 6),
        ("SPEC_NOT_APPROVED", 6),
        ("DEPENDENCY_UNMET", 6),
        ("ARTIFACT_HASH_MISMATCH", 6),
        ("IDEMPOTENCY_CONFLICT", 6),
        ("INTERNAL_ERROR", 1),
        ("UNKNOWN", 1),
    ] {
        let e = ClientError::Api {
            status: 400,
            code: code.into(),
            message: TOKEN.into(),
            details: Some(json!({"secret":TOKEN})),
        };
        assert_eq!(e.code(), code);
        assert_eq!(e.exit_code(), want);
        assert!(!format!("{e} {e:?}").contains(TOKEN));
    }
    assert_eq!(ClientError::Protocol.code(), "INTERNAL_ERROR");
    assert_eq!(ClientError::Usage("path").code(), "VALIDATION_ERROR");
    assert_eq!(ClientConfig::default().timeout, Duration::from_secs(30));
    for url in [
        "file:///bad",
        "http://test-token-0000@localhost",
        "http://localhost?x",
        "http://localhost#x",
        "http://@localhost",
    ] {
        let cfg = config(url.into());
        assert!(!format!("{cfg:?}").contains(TOKEN));
        let Err(e) = Client::new(cfg) else {
            panic!("accepted invalid base")
        };
        assert!(matches!(e, ClientError::Usage(_)));
        assert!(!format!("{e} {e:?}").contains(TOKEN));
    }
}

#[tokio::test]
async fn no_fallback() {
    timeout(Duration::from_secs(5), async {
        let dir = tempfile::tempdir().unwrap();
        let sentinel = dir.path().join("deliver.db");
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut cfg = config(format!("http://{}", listener.local_addr().unwrap()));
        cfg.timeout = Duration::from_secs(1);
        drop(listener);
        let c = Client::new(cfg).unwrap();
        let result = timeout(Duration::from_secs(2), c.call(ProjectCreate, create()))
            .await
            .unwrap();
        assert!(matches!(result, Err(ClientError::Unreachable)));
        let err = result.unwrap_err();
        assert_eq!(err.code(), "DAEMON_UNREACHABLE");
        assert_eq!(err.exit_code(), 7);
        assert!(!sentinel.exists());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    })
    .await
    .unwrap()
}

fn create() -> Args {
    Args {
        body: Some(json!({"slug":"demo","name":"Demo"})),
        ..Args::default()
    }
}

#[tokio::test]
async fn proxy_wire() {
    timeout(Duration::from_secs(30), exercise()).await.unwrap()
}

async fn respond(prefix: &str) -> Response {
    let ok = json!({"ok":true,"data":{},"meta":{"project":null,"next_cursor":null}});
    match prefix {
        "redirect" => (StatusCode::FOUND, [("location", "/next")]).into_response(),
        "slow" => {
            sleep(Duration::from_secs(2)).await;
            StatusCode::NO_CONTENT.into_response()
        }
        "broken" => {
            let stream = tokio_stream::iter([
                Ok(Bytes::from_static(b"{")),
                Err(std::io::Error::other("disconnect")),
            ]);
            Response::builder()
                .header("content-type", "application/json")
                .body(Body::from_stream(stream))
                .unwrap()
        }
        "unauthorized" => (
            StatusCode::UNAUTHORIZED,
            Json(json!({
                "ok":false,"error":{"code":"UNAUTHORIZED","message":TOKEN,"details":{"x":1}}
            })),
        )
            .into_response(),
        "bad" => ok.to_string().into_response(),
        "malformed" => ([("content-type", "application/json")], "{").into_response(),
        "wrong" => Json(json!({"ok":true})).into_response(),
        "large" => {
            // Valid JSON plus trailing whitespace, no Content-Length shortcut.
            let stream = tokio_stream::iter([
                Ok::<_, std::io::Error>(Bytes::from(ok.to_string())),
                Ok(Bytes::from(vec![b' '; 8 * 1024 * 1024])),
            ]);
            Response::builder()
                .header("content-type", "application/json")
                .body(Body::from_stream(stream))
                .unwrap()
        }
        _ => Json(ok).into_response(),
    }
}

async fn exercise() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let router = Router::new().fallback(
        move |method: Method, uri: Uri, headers: HeaderMap, body: Bytes| {
            let log = log.clone();
            async move {
                log.lock()
                    .unwrap()
                    .push((method, uri.clone(), headers, body));
                respond(uri.path().split('/').nth(1).unwrap()).await
            }
        },
    );
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let cfg = config(base.clone());
    assert!(!format!("{cfg:?}").contains(TOKEN));
    let c = Client::new(cfg).unwrap();
    let body = create().body.unwrap();
    let result = c
        .call(
            ProjectCreate,
            Args {
                idempotency_key: Some("key-1".into()),
                ..create()
            },
        )
        .await;
    assert!(
        matches!(
            result,
            Ok(Reply::Json {
                replayed: false,
                ..
            })
        ),
        "{result:?}"
    );
    let get = |slug: &str| Args {
        path: [("slug", slug.into())].into(),
        ..Args::default()
    };
    let anonymous = Client::new(ClientConfig {
        base_url: base.clone(),
        timeout: Duration::from_secs(3),
        ..Default::default()
    })
    .unwrap();
    anonymous.call(ProjectGet, get("a b?%#:+é")).await.unwrap();
    {
        let log = seen.lock().unwrap();
        let (method, uri, h, bytes) = &log[0];
        assert_eq!(method, Method::POST);
        assert_eq!(uri, "/api/v1/projects");
        assert_eq!(h["authorization"], format!("Bearer {TOKEN}"));
        assert_eq!(h["x-deliver-actor"], "runner");
        assert_eq!(h["x-deliver-source"], "mcp");
        assert_eq!(h["idempotency-key"], "key-1");
        assert_eq!(h["content-type"], "application/json");
        assert_eq!(serde_json::from_slice::<Value>(bytes).unwrap(), body);
        let (method, uri, h, bytes) = &log[1];
        assert_eq!(method, Method::GET);
        assert_eq!(uri, "/api/v1/projects/a%20b%3F%25%23%3A%2B%C3%A9");
        assert!(bytes.is_empty());
        for k in [
            "idempotency-key",
            "authorization",
            "x-deliver-actor",
            "content-type",
        ] {
            assert!(!h.contains_key(k))
        }
    }
    for k in ["project", "idempotency_key", "actor", "unknown"] {
        let mut args = create();
        args.body.as_mut().unwrap()[k] = json!("x");
        assert!(matches!(
            c.call(ProjectCreate, args).await,
            Err(ClientError::Usage(_))
        ));
    }
    for (op, args) in [
        (ProjectGet, get("")),
        (ProjectGet, get("a/b")),
        (ProjectGet, get("..")),
        (ProjectGet, Args::default()),
        (Health, get("unused")),
        (Health, create()),
        (
            Health,
            Args {
                idempotency_key: Some("x".into()),
                ..Args::default()
            },
        ),
        (
            ProjectCreate,
            Args {
                idempotency_key: Some("invalid key".into()),
                ..create()
            },
        ),
        (ProjectCreate, Args::default()),
        (
            Health,
            Args {
                query: vec![("q", "x".into())],
                ..Args::default()
            },
        ),
        (
            ProjectList,
            Args {
                query: vec![("limit", "1".into()); 2],
                ..Args::default()
            },
        ),
        (
            TaskPlan,
            Args {
                body: Some(
                    json!({"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"x","risk":"low","ac_keys":[],"unknown":1}]}),
                ),
                ..get("demo")
            },
        ),
    ] {
        assert!(
            matches!(c.call(op, args).await, Err(ClientError::Usage(_))),
            "{op:?}"
        );
    }
    assert_eq!(seen.lock().unwrap().len(), 2);
    for prefix in [
        "redirect",
        "broken",
        "bad",
        "wrong",
        "malformed",
        "large",
        "unauthorized",
        "slow",
    ] {
        let mut cfg = config(format!("{base}/{prefix}"));
        if prefix == "slow" {
            cfg.timeout = Duration::from_millis(250)
        }
        let c = Client::new(cfg).unwrap();
        let n = seen.lock().unwrap().len();
        let result = c.call(ProjectCreate, create()).await;
        assert_eq!(seen.lock().unwrap().len(), n + 1, "{prefix}");
        let e = result.unwrap_err();
        assert!(!format!("{e} {e:?}").contains(TOKEN));
        match prefix {
            "unauthorized" => {
                assert_eq!(e.exit_code(), 3);
                assert!(
                    matches!(e,ClientError::Api{status:401,details:Some(ref d),..} if d["x"]==1)
                );
            }
            "broken" => assert!(matches!(
                e,
                ClientError::Unreachable | ClientError::Protocol
            )),
            "slow" => assert!(matches!(e, ClientError::Unreachable)),
            _ => assert!(matches!(e, ClientError::Protocol), "{prefix}: {e:?}"),
        }
    }
    server.abort();
}

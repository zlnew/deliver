//! `novalit` binary: thin shell over fallible clap parsing, runtime
//! selection, and the init/serve/doctor commands. Never panics; every
//! failure is mapped to the CLI contract envelope + exit code.
mod args;
mod backend;
mod intent;
mod ledger;
mod mcp;
mod work;

use args::{CliError, CommandKind, Globals};
use backend::Backend;
use novalit_server::auth::ServerConfig;
use novalit_server::client::{Args as ClientArgs, Operation};
use novalit_server::routes::AppState;
use novalit_server::webhooks::{WebhookConfig, WebhookMode, WebhookWorker};
use novalit_server::{SseConfig, UiMode, serve_router};
use serde_json::{Value, json};
use std::net::SocketAddr;
use std::sync::Arc;

/// CLI payloads only; MCP stdio owns its own protocol stream.
pub(crate) fn emit_stdout(text: &str) {
    use std::io::Write as _;
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(text.trim_end().as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

/// The single stderr emission point (diagnostics and human errors).
fn emit_stderr(text: &str) {
    eprintln!("{}", text.trim_end());
}

pub(crate) fn success_envelope(g: &Globals, data: Value) -> String {
    let project = match &g.project {
        Some(p) => json!(p),
        None => Value::Null,
    };
    match serde_json::to_string(&json!({
        "ok": true,
        "data": data,
        "meta": {"project": project, "next_cursor": null},
    })) {
        Ok(s) => s,
        Err(_) => "{\"ok\":false,\"error\":{\"code\":\"INTERNAL_ERROR\",\"message\":\"internal error\",\"details\":{}}}".to_string(),
    }
}

fn error_envelope(err: &CliError, broken: Option<&novalit_core::types::GrtKey>) -> String {
    let details = broken.map_or_else(
        || err.details.clone().unwrap_or_else(|| json!({})),
        |key| json!({"grant_key":key.to_string()}),
    );
    match serde_json::to_string(&json!({
        "ok": false,
        "error": {"code": err.code, "message": err.message, "details": details},
    })) {
        Ok(s) => s,
        Err(_) => "{\"ok\":false,\"error\":{\"code\":\"INTERNAL_ERROR\",\"message\":\"internal error\",\"details\":{}}}".to_string(),
    }
}

#[test]
fn a3_safe_error_details() {
    use novalit_server::client::ClientError;
    let render = |status, code: &str, details| {
        let err = ClientError::Api {
            status,
            code: code.to_owned(),
            message: "untrusted".into(),
            details: Some(details),
        };
        let value: Value =
            serde_json::from_str(&error_envelope(&CliError::from_client(&err), None)).unwrap();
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

fn emit_error(json_mode: bool, err: &CliError) -> u8 {
    emit_failure(json_mode, err, None)
}
fn emit_failure(
    json_mode: bool,
    err: &CliError,
    broken: Option<&novalit_core::types::GrtKey>,
) -> u8 {
    if json_mode {
        emit_stdout(&error_envelope(err, broken));
    } else if let Some(key) = broken {
        emit_stderr(&format!("error[{}]: {} at {key}", err.code, err.message));
    } else {
        emit_stderr(&format!("error[{}]: {}", err.code, err.message));
    }
    err.exit
}

fn emit_success(g: &Globals, data: Value, human: Option<String>) -> u8 {
    if g.json {
        emit_stdout(&success_envelope(g, data));
    } else if !g.quiet
        && let Some(h) = human
    {
        emit_stdout(&h);
    }
    0
}

fn outcome_envelope(outcome: &backend::Outcome) -> String {
    let project = match &outcome.project {
        Some(p) => json!(p),
        None => Value::Null,
    };
    let next_cursor = match &outcome.next_cursor {
        Some(c) => json!(c),
        None => Value::Null,
    };
    match serde_json::to_string(&json!({
        "ok": true,
        "data": outcome.data,
        "meta": {"project": project, "next_cursor": next_cursor},
    })) {
        Ok(s) => s,
        Err(_) => "{\"ok\":false,\"error\":{\"code\":\"INTERNAL_ERROR\",\"message\":\"internal error\",\"details\":{}}}".to_string(),
    }
}

/// Emit one data-verb outcome: JSON envelope wins over quiet;
/// silent outcomes (follow/export stdout) already emitted.
fn emit_outcome(g: &Globals, outcome: &backend::Outcome) -> u8 {
    if outcome.silent {
        return 0;
    }
    if g.json {
        emit_stdout(&outcome_envelope(outcome));
    } else if !g.quiet
        && let Some(h) = &outcome.human
        && !h.is_empty()
    {
        emit_stdout(h);
    }
    0
}

fn cmd_init(g: &Globals, from: Option<&std::path::Path>) -> Result<u8, CliError> {
    let path = g.db_path.clone();
    if let Some(source) = from {
        if path
            .try_exists()
            .map_err(|_| CliError::internal("cannot check destination"))?
        {
            return Err(CliError::validation("destination database already exists"));
        }
        novalit_store::Store::copy_database(source, &path)
            .map_err(|_| CliError::internal("cannot copy the old database"))?;
    }
    let store = backend::open_store(&path)?;
    let schema_version = match store.doctor() {
        Ok(v) => match v.get("schema_version") {
            Some(s) => s.clone(),
            None => Value::Null,
        },
        Err(e) => return Err(CliError::from_store(&e)),
    };
    drop(store);
    let data = json!({
        "db": path.display().to_string(),
        "initialized": true,
        "schema_version": schema_version,
        "actor": g.actor,
    });
    let human = format!("Initialized {}", path.display());
    Ok(emit_success(g, data, Some(human)))
}

fn doctor_human(data: &Value) -> String {
    let scalar = |key: &str| -> String {
        match data.get(key) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Bool(b)) => b.to_string(),
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Array(items)) => items
                .iter()
                .filter_map(|i| i.as_str().map(str::to_string))
                .collect::<Vec<_>>()
                .join(", "),
            _ => "unknown".to_string(),
        }
    };
    let mut lines = vec![
        format!("schema_version: {}", scalar("schema_version")),
        format!("quick_check: {}", scalar("quick_check")),
    ];
    if let Some(wal) = data.get("wal") {
        for key in [
            "journal_mode",
            "page_count",
            "freelist_count",
            "page_size",
            "wal_autocheckpoint",
            "wal_bytes",
        ] {
            let v = match wal.get(key) {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                Some(Value::Bool(b)) => b.to_string(),
                _ => "unknown".to_string(),
            };
            lines.push(format!("{key}: {v}"));
        }
    }
    lines.push(format!("grant_chain_ok: {}", scalar("grant_chain_ok")));
    if let Some(key) = data.get("first_broken_grant_key").and_then(Value::as_str) {
        lines.push(format!("first_broken_grant_key: {key}"));
    }
    if let Some(proj) = data.get("first_broken_project").and_then(Value::as_str) {
        lines.push(format!("first_broken_project: {proj}"));
    }
    if let Some(outbox) = data.get("outbox") {
        for key in ["PENDING", "DELIVERING", "SENT", "DEAD"] {
            let v = match outbox.get(key) {
                Some(Value::Number(n)) => n.to_string(),
                _ => "0".to_string(),
            };
            lines.push(format!("outbox {key}: {v}"));
        }
    }
    lines.join("\n")
}

async fn cmd_doctor(g: &Globals) -> Result<u8, CliError> {
    let data = match backend::select_backend(g)? {
        Backend::Proxy(client) => {
            let reply = client
                .call(Operation::Doctor, ClientArgs::default())
                .await
                .map_err(|e| CliError::from_client(&e))?;
            match reply {
                novalit_server::client::Reply::Json { data, .. } => data,
                novalit_server::client::Reply::Markdown(_)
                | novalit_server::client::Reply::Light(_) => {
                    return Err(CliError::internal("invalid daemon response"));
                }
            }
        }
        Backend::Direct(path) => {
            // No directory creation on doctor; Store::open applies any
            // pending migrations idempotently.
            let store = backend::open_store(&path)?;
            match store.doctor() {
                Ok(v) => v,
                Err(e) => return Err(CliError::from_store(&e)),
            }
        }
    };
    let human = doctor_human(&data);
    Ok(emit_success(g, data, Some(human)))
}

#[cfg(unix)]
pub(crate) async fn wait_for_shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    match (
        signal(SignalKind::interrupt()),
        signal(SignalKind::terminate()),
    ) {
        (Ok(mut intr), Ok(mut term)) => {
            tokio::select! {
                _ = intr.recv() => {}
                _ = term.recv() => {}
            }
        }
        _ => {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}

#[cfg(not(unix))]
pub(crate) async fn wait_for_shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
}

struct HttpServer {
    listener: tokio::net::TcpListener,
    config: ServerConfig,
    store: Arc<novalit_store::Store>,
    actual: SocketAddr,
}

async fn http_server(
    g: &Globals,
    http: &args::HttpOptions,
    default: SocketAddr,
) -> Result<HttpServer, CliError> {
    if !http.public_hosts.is_empty() && g.token.as_ref().is_none_or(|t| t.trim().is_empty()) {
        return Err(CliError::validation(
            "a non-empty token is required for --public-host",
        ));
    }
    let requested = match http.bind.as_deref() {
        Some(addr) => addr
            .parse()
            .map_err(|_| CliError::validation("invalid bind address"))?,
        None => default,
    };
    // Refuse non-loopback binds without a token (and empty tokens)
    // before touching the database or the port.
    if ServerConfig::new(requested, g.token.clone()).is_err() {
        return Err(CliError::validation(
            "a non-empty token is required for non-loopback bind",
        ));
    }
    let store = Arc::new(backend::open_store(&g.db_path)?);

    let listener = match tokio::net::TcpListener::bind(requested).await {
        Ok(l) => l,
        Err(_) => return Err(CliError::internal("failed to start server")),
    };
    let actual = match listener.local_addr() {
        Ok(a) => a,
        Err(_) => return Err(CliError::internal("failed to start server")),
    };
    let mut config = match ServerConfig::new(actual, g.token.clone()) {
        Ok(c) => c,
        Err(_) => {
            return Err(CliError::validation(
                "a non-empty token is required for non-loopback bind",
            ));
        }
    };

    for host in &http.public_hosts {
        config = config.with_authority(host.clone());
    }
    Ok(HttpServer {
        listener,
        config,
        store,
        actual,
    })
}

async fn cmd_serve(
    g: &Globals,
    http: &args::HttpOptions,
    no_ui: bool,
    no_webhooks: bool,
) -> Result<u8, CliError> {
    let HttpServer {
        listener,
        config,
        store,
        actual,
    } = http_server(g, http, SocketAddr::from(([127, 0, 0, 1], 7420))).await?;
    let mode = if no_webhooks {
        WebhookMode::Disabled
    } else {
        WebhookMode::Enabled
    };
    let worker = match WebhookWorker::spawn(store.clone(), WebhookConfig::default(), mode) {
        Ok(w) => w,
        Err(_) => return Err(CliError::internal("failed to start server")),
    };
    let mut state = AppState::new(store);
    if let Some(handle) = &worker {
        state = state.with_webhook_signal(handle.notifier());
    }
    let ui = if no_ui {
        UiMode::Disabled
    } else {
        UiMode::Enabled
    };
    let router = serve_router(config, state, SseConfig::default(), ui);
    emit_stderr(&format!("listening on http://{actual}"));
    novalit_server::serve_http(listener, router, worker, wait_for_shutdown_signal())
        .await
        .map_err(|_| CliError::internal("server error"))?;
    Ok(0)
}

// Parsing failed, so even a token after the offending argument can appear
// in clap's diagnostic. Check both flag forms and the environment.
fn contains_token(message: &str, argv: &[std::ffi::OsString]) -> bool {
    let exposed = |token: &str| !token.is_empty() && message.contains(token);
    std::env::var("NOVALIT_TOKEN").is_ok_and(|t| exposed(&t))
        || argv
            .windows(2)
            .any(|pair| pair[0] == "--token" && exposed(&pair[1].to_string_lossy()))
        || argv.iter().any(|arg| {
            arg.to_string_lossy()
                .strip_prefix("--token=")
                .is_some_and(exposed)
        })
}

async fn run() -> u8 {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_max_level(tracing_subscriber::filter::LevelFilter::WARN)
        .init();
    let argv: Vec<std::ffi::OsString> = std::env::args_os().collect();
    let matches = match args::build_cli().try_get_matches_from(argv.clone()) {
        Ok(m) => m,
        Err(e) => {
            // No parsed command exists yet. Fail closed for an attempted
            // stdio invocation, even with invalid flags or --json.
            let mut raw = argv.iter().skip(1);
            let stdio = raw.any(|arg| arg == "mcp") && raw.any(|arg| arg == "stdio");
            if stdio {
                if args::is_help_or_version(&e) {
                    emit_stderr(&e.render().to_string());
                    return 0;
                }
                return emit_error(false, &CliError::validation("invalid arguments"));
            }
            if args::is_help_or_version(&e) {
                emit_stdout(&e.render().to_string());
                return 0;
            }
            let err = CliError::validation("invalid arguments");
            if args::json_requested(&argv) {
                return emit_error(true, &err);
            }
            // An option-like public host may itself contain userinfo.
            if argv.windows(2).any(|pair| {
                pair[0] == "--public-host" && pair[1].to_string_lossy().starts_with('-')
            }) {
                return emit_error(
                    false,
                    &CliError::validation(
                        "invalid public host: --public-host requires a host value",
                    ),
                );
            }
            let message = e.render().to_string();
            if contains_token(&message, &argv) {
                return emit_error(false, &err);
            }
            emit_stderr(&message);
            return 2;
        }
    };
    let stdio = matches
        .subcommand_matches("mcp")
        .is_some_and(|m| m.subcommand_name() == Some("stdio"));
    let (globals, command) = match args::resolve(&matches) {
        Ok(pair) => pair,
        Err(e) => return emit_error(!stdio && args::json_requested(&argv), &e),
    };
    let mut broken = None;
    let result: Result<u8, CliError> = match &command {
        CommandKind::Init(from) => cmd_init(&globals, from.as_deref()),
        CommandKind::McpStdio => mcp::stdio(&globals).await,
        CommandKind::McpHttp(http) => mcp::http(&globals, http).await,
        CommandKind::Doctor => cmd_doctor(&globals).await,
        CommandKind::Serve {
            http,
            no_ui,
            no_webhooks,
        } => cmd_serve(&globals, http, *no_ui, *no_webhooks).await,
        CommandKind::Intent(cmd) => intent::run(&globals, cmd)
            .await
            .map(|o| emit_outcome(&globals, &o)),
        CommandKind::Work(cmd) => work::run(&globals, cmd)
            .await
            .map(|o| emit_outcome(&globals, &o)),
        CommandKind::Ledger(cmd) => ledger::run(&globals, cmd, &mut broken)
            .await
            .map(|o| emit_outcome(&globals, &o)),
    };
    match result {
        Ok(code) => code,
        Err(e) => emit_failure(!stdio && globals.json, &e, broken.as_ref()),
    }
}

fn main() -> std::process::ExitCode {
    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    else {
        return std::process::ExitCode::from(emit_error(
            false,
            &CliError::internal("failed to start runtime"),
        ));
    };
    let code = runtime.block_on(run());
    // Dropping a runtime otherwise waits indefinitely for blocking work,
    // including a SQLite writer still waiting for another process's lock.
    runtime.shutdown_timeout(std::time::Duration::from_millis(200));
    std::process::ExitCode::from(code)
}

//! Ledger verbs (the CLI contract sections 4.7-4.8): attention,
//! grants, webhooks, events/follow and Markdown export.
use crate::args::{
    CliError, Globals, confirm_arg, cursor_arg, flag_arg, get_req_str, get_str, limit_arg, opt_arg,
    pos_arg, query_limit, query_push, req_arg,
};
use crate::backend::{
    Backend, Outcome, audit, client_args, direct_call, encode_segment, outcome_from_detail,
    outcome_from_list, outcome_from_response, proxy_outcome, require_project, select_backend,
    split_csv,
};
use clap::{ArgMatches, Command};
use deliver_core::types::{AttentionDecision, GrtKey};
use deliver_server::client::{Operation, Reply};
use deliver_server::webhooks::{WebhookConfig, build_webhook_client, drain};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write as IoWrite};
use std::net::{TcpStream, ToSocketAddrs};
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub enum Cmd {
    AttentionList {
        status: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    AttentionShow {
        key: String,
    },
    AttentionResolve {
        key: String,
        decision: String,
        override_flag: bool,
        comment: Option<String>,
        to_rev: Option<i64>,
        criteria: Option<String>,
        confirm: bool,
    },
    GrantList {
        task: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    GrantShow {
        key: String,
    },
    GrantVerify {
        grant: Option<String>,
    },
    WebhookAdd {
        url: String,
        events: String,
        secret: String,
    },
    WebhookList {
        limit: Option<u16>,
        cursor: Option<String>,
    },
    WebhookRemove {
        key: String,
        confirm: bool,
    },
    WebhookOutbox {
        status: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    WebhookFlush {
        retry_dead: bool,
    },
    Events {
        since: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
        follow: bool,
    },
    Export {
        spec: Option<String>,
        out: Option<String>,
    },
}

pub fn attention_command() -> Command {
    Command::new("attention")
        .about("Manage the attention queue")
        .subcommand_required(true)
        .subcommand(
            Command::new("list")
                .about("List attention items")
                .arg(opt_arg("status", "status", "STATUS", "OPEN or RESOLVED"))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(
            Command::new("show")
                .about("Show an attention item")
                .arg(pos_arg("attention_key", "ATN-XXX", "Attention key")),
        )
        .subcommand(
            Command::new("resolve")
                .about("Resolve an attention item")
                .arg(pos_arg("attention_key", "ATN-XXX", "Attention key"))
                .arg(
                    req_arg("decision", "decision", "DECISION", "Resolution decision")
                        .value_parser([
                            "APPROVE",
                            "REQUEST_REVISION",
                            "REJECT",
                            "REPIN_SPEC",
                            "CANCEL",
                        ]),
                )
                .arg(flag_arg(
                    "override",
                    "override",
                    "Human override (APPROVE only)",
                ))
                .arg(opt_arg("comment", "comment", "TEXT", "Resolution comment"))
                .arg(
                    opt_arg("to-rev", "to-rev", "N", "Target revision for REPIN_SPEC")
                        .value_parser(clap::value_parser!(i64)),
                )
                .arg(opt_arg(
                    "criteria",
                    "criteria",
                    "AC-KEYS",
                    "Replacement AC keys for REPIN_SPEC",
                ))
                .arg(confirm_arg()),
        )
}

pub fn grant_command() -> Command {
    Command::new("grant")
        .about("Manage delivery grants")
        .subcommand_required(true)
        .subcommand(
            Command::new("list")
                .about("List grants")
                .arg(opt_arg("task", "task", "TASK-XXX", "Task key filter"))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(Command::new("show").about("Show a grant").arg(pos_arg(
            "grant_key",
            "GRT-XXX",
            "Grant key",
        )))
        .subcommand(
            Command::new("verify")
                .about("Verify the grant hash chain (defaults to --all)")
                .arg(
                    clap::Arg::new("grant_key")
                        .value_name("GRT-XXX")
                        .required(false)
                        .conflicts_with("all")
                        .help("Grant key to verify through"),
                )
                .arg(flag_arg("all", "all", "Verify the whole chain")),
        )
}

pub fn webhook_command() -> Command {
    Command::new("webhook")
        .about("Manage webhooks and the outbox")
        .subcommand_required(true)
        .subcommand(
            Command::new("add")
                .about("Register a webhook")
                .arg(req_arg("url", "url", "URL", "HTTPS destination URL"))
                .arg(req_arg(
                    "events",
                    "events",
                    "EVENTS",
                    "Comma-separated event types or *",
                ))
                .arg(req_arg(
                    "secret",
                    "secret",
                    "REF",
                    "Secret reference, e.g. env:VAR",
                )),
        )
        .subcommand(
            Command::new("list")
                .about("List webhooks")
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(
            Command::new("remove")
                .about("Disable a webhook")
                .arg(pos_arg("wh_key", "WH-XXX", "Webhook key"))
                .arg(confirm_arg()),
        )
        .subcommand(
            Command::new("outbox")
                .about("Inspect the webhook outbox")
                .arg(opt_arg(
                    "status",
                    "status",
                    "STATUS",
                    "PENDING, DELIVERING, SENT or DEAD",
                ))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(
            Command::new("flush")
                .about("Flush pending webhook deliveries")
                .arg(flag_arg(
                    "retry-dead",
                    "retry-dead",
                    "Also requeue DEAD deliveries",
                )),
        )
}

pub fn events_command() -> Command {
    Command::new("events")
        .about("List or follow audit events")
        .arg(opt_arg(
            "since",
            "since",
            "EVENT-ID",
            "Only events after this event id",
        ))
        .arg(limit_arg())
        .arg(cursor_arg())
        .arg(flag_arg(
            "follow",
            "follow",
            "Tail new events (one envelope per line)",
        ))
}

pub fn export_command() -> Command {
    Command::new("export")
        .about("Export project data")
        .arg(req_arg("format", "format", "FORMAT", "Export format").value_parser(["markdown"]))
        .arg(opt_arg("spec", "spec", "SPEC-XXX", "Only this spec"))
        .arg(opt_arg(
            "out",
            "out",
            "DIR",
            "Output directory, or - for stdout",
        ))
}

pub fn parse(name: &str, m: &ArgMatches) -> Result<Cmd, CliError> {
    let cmd = match (name, m.subcommand()) {
        ("attention", Some(("list", s))) => Cmd::AttentionList {
            status: get_str(s, "status"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("attention", Some(("show", s))) => Cmd::AttentionShow {
            key: get_req_str(s, "attention_key")?,
        },
        ("attention", Some(("resolve", s))) => Cmd::AttentionResolve {
            key: get_req_str(s, "attention_key")?,
            decision: get_req_str(s, "decision")?,
            override_flag: s.get_flag("override"),
            comment: get_str(s, "comment"),
            to_rev: s.get_one::<i64>("to-rev").copied(),
            criteria: get_str(s, "criteria"),
            confirm: s.get_flag("confirm"),
        },
        ("grant", Some(("list", s))) => Cmd::GrantList {
            task: get_str(s, "task"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("grant", Some(("show", s))) => Cmd::GrantShow {
            key: get_req_str(s, "grant_key")?,
        },
        ("grant", Some(("verify", s))) => Cmd::GrantVerify {
            grant: get_str(s, "grant_key"),
        },
        ("webhook", Some(("add", s))) => Cmd::WebhookAdd {
            url: get_req_str(s, "url")?,
            events: get_req_str(s, "events")?,
            secret: get_req_str(s, "secret")?,
        },
        ("webhook", Some(("list", s))) => Cmd::WebhookList {
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("webhook", Some(("remove", s))) => Cmd::WebhookRemove {
            key: get_req_str(s, "wh_key")?,
            confirm: s.get_flag("confirm"),
        },
        ("webhook", Some(("outbox", s))) => Cmd::WebhookOutbox {
            status: get_str(s, "status"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("webhook", Some(("flush", s))) => Cmd::WebhookFlush {
            retry_dead: s.get_flag("retry-dead"),
        },
        ("events", _) => Cmd::Events {
            since: get_str(m, "since"),
            limit: m.get_one::<u16>("limit").copied(),
            cursor: get_str(m, "cursor"),
            follow: m.get_flag("follow"),
        },
        ("export", _) => Cmd::Export {
            spec: get_str(m, "spec"),
            out: get_str(m, "out"),
        },
        _ => return Err(CliError::validation("invalid arguments")),
    };
    Ok(cmd)
}

async fn run_export(
    g: &Globals,
    slug: &str,
    spec: &Option<String>,
    out: &Option<String>,
) -> Result<Outcome, CliError> {
    let markdown = match select_backend(g)? {
        Backend::Proxy(client) => {
            let mut q = Vec::new();
            query_push(&mut q, "spec_key", spec);
            let args = client_args(g, false, &[("slug", slug.to_string())], q, None);
            match client.call(Operation::ExportMarkdown, args).await {
                Ok(Reply::Markdown(text)) => text,
                Ok(Reply::Json { .. }) => {
                    return Err(CliError::internal("invalid daemon response"));
                }
                Err(e) => return Err(CliError::from_client(&e)),
            }
        }
        Backend::Direct(_) => {
            let owned_spec = spec.clone();
            direct_call(g, |s| s.export_markdown(slug, owned_spec.as_deref()))?
        }
    };
    match out.as_deref() {
        None | Some("-") => {
            if g.json {
                Ok(Outcome::new(
                    json!({"markdown": markdown}),
                    Some(slug.to_string()),
                    None,
                ))
            } else {
                crate::emit_stdout(&markdown);
                Ok(Outcome::silent())
            }
        }
        Some(dir) => {
            let dir_path = std::path::Path::new(dir);
            std::fs::create_dir_all(dir_path)
                .map_err(|_| CliError::internal("cannot write export"))?;
            let file = format!("{slug}.md");
            std::fs::write(dir_path.join(&file), &markdown)
                .map_err(|_| CliError::internal("cannot write export"))?;
            Ok(Outcome::new(
                json!({"file": file}),
                Some(slug.to_string()),
                None,
            ))
        }
    }
}

fn emit_follow_event(g: &Globals, event: &Value) {
    if g.json {
        crate::emit_stdout(&crate::success_envelope(g, event.clone()));
    } else if !g.quiet {
        let id = event.get("event_id").and_then(Value::as_str).unwrap_or("");
        let ty = event.get("type").and_then(Value::as_str).unwrap_or("");
        let entity = event
            .get("entity_key")
            .and_then(Value::as_str)
            .unwrap_or("");
        crate::emit_stdout(&format!("{id} {ty} {entity}"));
    }
}

enum SseFail {
    Retryable,
    Terminal(CliError),
}

fn parse_server(server: &str) -> Option<(String, String, bool)> {
    let (scheme, rest) = server.split_once("://")?;
    let https = match scheme {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    let (authority, prefix) = match rest.split_once('/') {
        Some((a, p)) => (a.to_string(), format!("/{p}")),
        None => (rest.to_string(), String::new()),
    };
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let prefix = prefix.trim_end_matches('/').to_string();
    Some((authority, prefix, https))
}

fn header_safe(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| (0x20..0x7f).contains(&b) && b != b'\r' && b != b'\n')
}

enum LineRead {
    Line(String),
    Eof,
    Stopped,
    Failed,
}

/// Read one line, keeping partial bytes across socket read timeouts:
/// bytes already consumed for an incomplete line stay in `pending`
/// until the terminating `\n` arrives, so a line split across TCP
/// reads with a >200 ms gap is never corrupted.
fn next_line(
    reader: &mut BufReader<TcpStream>,
    pending: &mut String,
    stop: &AtomicBool,
) -> LineRead {
    loop {
        if let Some(pos) = pending.find('\n') {
            return LineRead::Line(pending.drain(..=pos).collect());
        }
        let mut chunk = String::new();
        match reader.read_line(&mut chunk) {
            Ok(0) => {
                if pending.is_empty() {
                    return LineRead::Eof;
                }
                return LineRead::Line(std::mem::take(pending));
            }
            Ok(_) => pending.push_str(&chunk),
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                // Preserve any partial-line bytes consumed before the
                // timeout; only the stop check may abandon the line.
                pending.push_str(&chunk);
                if stop.load(Ordering::SeqCst) {
                    return LineRead::Stopped;
                }
            }
            Err(_) => return LineRead::Failed,
        }
    }
}

/// One SSE session on a blocking thread. Emits follow envelopes
/// directly, skips `: keepalive` comments, deduplicates by event id,
/// and returns the last applied id for Last-Event-ID resume.
fn sse_session(
    g: &Globals,
    slug: &str,
    mut last: Option<String>,
    stop: &Arc<AtomicBool>,
) -> Result<Option<String>, SseFail> {
    let server = g.server.clone().unwrap_or_default();
    let (authority, prefix, https) = parse_server(&server).ok_or(SseFail::Retryable)?;
    if https {
        return Err(SseFail::Retryable);
    }
    let addr = authority
        .to_socket_addrs()
        .ok()
        .and_then(|mut it| it.next())
        .ok_or(SseFail::Retryable)?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))
        .map_err(|_| SseFail::Retryable)?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut target = format!("{prefix}/api/v1/events?project={}", encode_segment(slug));
    if let Some(id) = &last {
        target.push_str(&format!("&since={}", encode_segment(id)));
    }
    let mut req = format!(
        "GET {target} HTTP/1.1\r\nHost: {authority}\r\nAccept: text/event-stream\r\nConnection: close\r\nX-Deliver-Source: cli\r\n"
    );
    if header_safe(&g.actor) {
        req.push_str(&format!("X-Deliver-Actor: {}\r\n", g.actor));
    }
    if let Some(token) = &g.token {
        if !header_safe(token) {
            return Err(SseFail::Terminal(CliError::validation("invalid arguments")));
        }
        req.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    if let Some(id) = &last {
        req.push_str(&format!("Last-Event-ID: {id}\r\n"));
    }
    req.push_str("\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|_| SseFail::Retryable)?;
    let mut reader = BufReader::new(stream);
    let mut pending = String::new();
    // Status line + headers (bounded).
    let mut total = 0usize;
    let status_line = loop {
        match next_line(&mut reader, &mut pending, stop) {
            LineRead::Line(line) => {
                total += line.len();
                if total > 16_384 {
                    return Err(SseFail::Retryable);
                }
                if line.trim().is_empty() {
                    continue;
                }
                break line;
            }
            LineRead::Stopped => return Ok(last),
            LineRead::Eof | LineRead::Failed => return Err(SseFail::Retryable),
        }
    };
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or(SseFail::Retryable)?;
    // Header block ends at the first empty line.
    loop {
        match next_line(&mut reader, &mut pending, stop) {
            LineRead::Line(line) => {
                total += line.len();
                if total > 16_384 {
                    return Err(SseFail::Retryable);
                }
                if line.trim().is_empty() {
                    break;
                }
            }
            LineRead::Stopped => return Ok(last),
            LineRead::Eof | LineRead::Failed => return Err(SseFail::Retryable),
        }
    }
    if status != 200 {
        // Drain a bounded error body so the mapping below is stable;
        // the historical probe normally reports errors first.
        return Err(match status {
            400 => SseFail::Terminal(CliError::validation("invalid arguments")),
            401 | 403 => SseFail::Terminal(CliError {
                code: "UNAUTHORIZED",
                message: "unauthorized".to_string(),
                exit: 3,
                details: None,
            }),
            _ => SseFail::Retryable,
        });
    }
    let mut frame_id: Option<String> = None;
    let mut frame_data = String::new();
    'read: loop {
        let line = match next_line(&mut reader, &mut pending, stop) {
            LineRead::Line(line) => line,
            LineRead::Stopped => return Ok(last),
            LineRead::Eof | LineRead::Failed => break 'read,
        };
        let text = line.trim_end_matches(['\r', '\n']);
        if text.is_empty() {
            if !frame_data.is_empty() {
                let data_text = frame_data.clone();
                frame_data.clear();
                if let Ok(event) = serde_json::from_str::<Value>(&data_text) {
                    let id = frame_id.clone().or_else(|| {
                        event
                            .get("event_id")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });
                    let duplicate = match (&id, &last) {
                        (Some(id), Some(last_id)) => id <= last_id,
                        _ => false,
                    };
                    if !duplicate {
                        emit_follow_event(g, &event);
                        if let Some(id) = id {
                            last = Some(id);
                        }
                    }
                }
                frame_id = None;
            }
            continue 'read;
        }
        if text.starts_with(':') {
            // SSE comment, e.g. `: keepalive` — never emitted.
            continue 'read;
        }
        let (field, value) = match text.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (text, ""),
        };
        match field {
            "id" => frame_id = Some(value.to_string()),
            "data" => {
                if !frame_data.is_empty() {
                    frame_data.push('\n');
                }
                frame_data.push_str(value);
            }
            _ => {}
        }
    }
    Ok(last)
}

async fn run_follow(g: &Globals, slug: &str, since: &Option<String>) -> Result<Outcome, CliError> {
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let signal_handle = tokio::spawn(async move {
        crate::wait_for_shutdown_signal().await;
        stop2.store(true, Ordering::SeqCst);
    });
    let result = run_follow_inner(g, slug, since, &stop).await;
    signal_handle.abort();
    result.map(|()| Outcome::silent())
}

async fn run_follow_inner(
    g: &Globals,
    slug: &str,
    since: &Option<String>,
    stop: &Arc<AtomicBool>,
) -> Result<(), CliError> {
    match select_backend(g)? {
        Backend::Direct(path) => {
            let store = crate::backend::open_store(&path)?;
            let mut last: Option<String> = since.clone();
            loop {
                if stop.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let since_ref = last.clone();
                let env = {
                    let start = std::time::Instant::now();
                    let budget = Duration::from_secs(5);
                    let mut delay = Duration::from_millis(2);
                    loop {
                        match store.list_events(slug, since_ref.as_deref(), Some(200), None) {
                            Ok(v) => break v,
                            Err(deliver_store::StoreError::Busy) => {
                                let elapsed = start.elapsed();
                                if elapsed >= budget {
                                    return Err(CliError::conflict());
                                }
                                std::thread::sleep(delay.min(budget - elapsed));
                                delay = (delay * 2).min(Duration::from_millis(50));
                            }
                            Err(e) => return Err(CliError::from_store(&e)),
                        }
                    }
                };
                let rows = env["data"]["events"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                if rows.is_empty() {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                }
                for event in &rows {
                    if let Some(id) = event.get("event_id").and_then(Value::as_str) {
                        let duplicate = last.as_ref().is_some_and(|last_id| {
                            id.len() <= last_id.len() && id <= last_id.as_str()
                        });
                        if duplicate {
                            continue;
                        }
                        emit_follow_event(g, event);
                        last = Some(id.to_string());
                    }
                }
            }
        }
        Backend::Proxy(client) => {
            // Historical pages first (validates project + cursor with
            // the shared client before any streaming starts).
            let mut last: Option<String> = since.clone();
            loop {
                if stop.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let mut q: Vec<(&'static str, String)> = Vec::new();
                query_push(&mut q, "since", &last);
                q.push(("limit", "200".to_string()));
                let args = client_args(g, false, &[("slug", slug.to_string())], q, None);
                let out = proxy_outcome(&client, Operation::EventList, args).await?;
                let rows = out.data["events"].as_array().cloned().unwrap_or_default();
                if rows.is_empty() {
                    break;
                }
                for event in &rows {
                    if let Some(id) = event.get("event_id").and_then(Value::as_str) {
                        emit_follow_event(g, event);
                        last = Some(id.to_string());
                    }
                }
                if rows.len() < 200 {
                    break;
                }
            }
            // HTTPS proxies cannot use the plain-socket SSE session;
            // tail them by polling the same historical operation.
            let server = g.server.clone().unwrap_or_default();
            let is_https = server.starts_with("https://");
            if is_https {
                loop {
                    if stop.load(Ordering::SeqCst) {
                        return Ok(());
                    }
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let mut q: Vec<(&'static str, String)> = Vec::new();
                    query_push(&mut q, "since", &last);
                    q.push(("limit", "200".to_string()));
                    let args = client_args(g, false, &[("slug", slug.to_string())], q, None);
                    let out = proxy_outcome(&client, Operation::EventList, args).await?;
                    let rows = out.data["events"].as_array().cloned().unwrap_or_default();
                    for event in &rows {
                        if let Some(id) = event.get("event_id").and_then(Value::as_str) {
                            emit_follow_event(g, event);
                            last = Some(id.to_string());
                        }
                    }
                }
            }
            // SSE tail with Last-Event-ID resume and bounded backoff.
            let mut backoff = Duration::from_millis(250);
            while !stop.load(Ordering::SeqCst) {
                let g_owned = g.clone();
                let slug_owned = slug.to_string();
                let last_owned = last.clone();
                let stop_owned = stop.clone();
                let joined = tokio::task::spawn_blocking(move || {
                    sse_session(&g_owned, &slug_owned, last_owned, &stop_owned)
                })
                .await;
                match joined {
                    Ok(Ok(new_last)) => {
                        last = new_last;
                    }
                    Ok(Err(SseFail::Terminal(e))) => return Err(e),
                    Ok(Err(SseFail::Retryable)) => {}
                    Err(_) => return Err(CliError::internal("internal error")),
                }
                if stop.load(Ordering::SeqCst) {
                    return Ok(());
                }
                tokio::time::sleep(backoff).await;
                backoff = (backoff * 2).min(Duration::from_secs(5));
            }
            Ok(())
        }
    }
}

pub async fn run(g: &Globals, cmd: &Cmd, broken: &mut Option<GrtKey>) -> Result<Outcome, CliError> {
    match cmd {
        Cmd::AttentionList {
            status,
            limit,
            cursor,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    query_push(&mut q, "status", status);
                    query_limit(&mut q, limit);
                    query_push(&mut q, "cursor", cursor);
                    let args = client_args(g, false, &[("slug", slug)], q, None);
                    proxy_outcome(&client, Operation::AttentionList, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_attention(&slug, status.as_deref(), *limit, cursor.as_deref())
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::AttentionShow { key } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        false,
                        &[("slug", slug.clone()), ("attention_key", key.clone())],
                        Vec::new(),
                        None,
                    );
                    proxy_outcome(&client, Operation::AttentionGet, args).await
                }
                Backend::Direct(_) => {
                    let data = direct_call(g, |s| s.show_attention(&slug, key))?;
                    Ok(outcome_from_detail(data, Some(slug)))
                }
            }
        }
        Cmd::AttentionResolve {
            key,
            decision,
            override_flag,
            comment,
            to_rev,
            criteria,
            confirm,
        } => {
            let slug = require_project(g)?;
            let ac_keys: Option<Vec<String>> = criteria.as_ref().map(|c| split_csv(c));
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut body = json!({"decision": decision, "confirm": confirm});
                    if *override_flag {
                        body["override"] = json!(true);
                    }
                    if let Some(c) = comment {
                        body["comment"] = json!(c);
                    }
                    if let Some(r) = to_rev {
                        body["to_rev"] = json!(r);
                    }
                    if let Some(keys) = &ac_keys {
                        body["ac_keys"] = json!(keys);
                    }
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("attention_key", key.clone())],
                        Vec::new(),
                        Some(body),
                    );
                    proxy_outcome(&client, Operation::AttentionResolve, args).await
                }
                Backend::Direct(_) => {
                    let parsed = AttentionDecision::from_str(decision)
                        .map_err(|_| CliError::validation("invalid arguments"))?;
                    let resp = direct_call(g, |s| {
                        let refs: Option<Vec<&str>> = ac_keys
                            .as_ref()
                            .map(|keys| keys.iter().map(String::as_str).collect());
                        s.resolve_attention(
                            audit(g),
                            &slug,
                            key,
                            deliver_store::ResolveRequest {
                                decision: parsed,
                                confirm: *confirm,
                                override_flag: (*override_flag).then_some(true),
                                comment: comment.as_deref(),
                                to_rev: *to_rev,
                                ac_keys: refs.as_deref(),
                            },
                        )
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::GrantList {
            task,
            limit,
            cursor,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    query_push(&mut q, "task_key", task);
                    query_limit(&mut q, limit);
                    query_push(&mut q, "cursor", cursor);
                    let args = client_args(g, false, &[("slug", slug)], q, None);
                    proxy_outcome(&client, Operation::GrantList, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_grants(&slug, task.as_deref(), *limit, cursor.as_deref())
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::GrantShow { key } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        false,
                        &[("slug", slug.clone()), ("grant_key", key.clone())],
                        Vec::new(),
                        None,
                    );
                    proxy_outcome(&client, Operation::GrantGet, args).await
                }
                Backend::Direct(_) => {
                    let data = direct_call(g, |s| s.show_grant(&slug, key))?;
                    Ok(outcome_from_detail(data, Some(slug)))
                }
            }
        }
        Cmd::GrantVerify { grant } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let body = grant.as_ref().map(|k| json!({"grant_key": k}));
                    let args = client_args(g, true, &[("slug", slug)], Vec::new(), body);
                    match client.call(Operation::GrantVerify, args).await {
                        Ok(Reply::Json { data, meta, .. }) => Ok(Outcome::new(
                            data,
                            meta["project"].as_str().map(str::to_owned),
                            meta["next_cursor"].as_str().map(str::to_owned),
                        )),
                        Ok(Reply::Markdown(_)) => {
                            Err(CliError::internal("invalid daemon response"))
                        }
                        Err(e) => {
                            // Only surface a validated human key, never raw daemon details.
                            if let deliver_server::client::ClientError::Api {
                                status: 409,
                                code,
                                details: Some(details),
                                ..
                            } = &e
                                && code == "CONFLICT"
                            {
                                *broken = details["grant_key"]
                                    .as_str()
                                    .and_then(|key| key.parse().ok());
                            }
                            Err(CliError::from_client(&e))
                        }
                    }
                }
                Backend::Direct(_) => {
                    let result = direct_call(g, |s| s.verify_grants(&slug, grant.as_deref()))?;
                    match result {
                        Ok(verified) => Ok(Outcome::new(
                            json!({"verified": verified}),
                            Some(slug),
                            None,
                        )),
                        Err(key) => {
                            *broken = key.parse().ok();
                            Err(CliError::conflict())
                        }
                    }
                }
            }
        }
        Cmd::WebhookAdd {
            url,
            events,
            secret,
        } => {
            let slug = require_project(g)?;
            let event_list = split_csv(events);
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let body = json!({"url": url, "events": event_list, "secret_ref": secret});
                    let args = client_args(g, true, &[("slug", slug)], Vec::new(), Some(body));
                    proxy_outcome(&client, Operation::WebhookAdd, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        let refs: Vec<&str> = event_list.iter().map(String::as_str).collect();
                        s.add_webhook(audit(g), &slug, url, &refs, secret)
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::WebhookList { limit, cursor } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    query_limit(&mut q, limit);
                    query_push(&mut q, "cursor", cursor);
                    let args = client_args(g, false, &[("slug", slug)], q, None);
                    proxy_outcome(&client, Operation::WebhookList, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_webhooks(&slug, limit.unwrap_or(50), cursor.as_deref())
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::WebhookRemove { key, confirm } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("wh_key", key.clone())],
                        Vec::new(),
                        Some(json!({"confirm": confirm})),
                    );
                    proxy_outcome(&client, Operation::WebhookRemove, args).await
                }
                Backend::Direct(_) => {
                    let resp =
                        direct_call(g, |s| s.remove_webhook(audit(g), &slug, key, *confirm))?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::WebhookOutbox {
            status,
            limit,
            cursor,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    query_push(&mut q, "status", status);
                    query_limit(&mut q, limit);
                    query_push(&mut q, "cursor", cursor);
                    let args = client_args(g, false, &[("slug", slug)], q, None);
                    proxy_outcome(&client, Operation::WebhookOutbox, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_outbox(
                            &slug,
                            status.as_deref(),
                            limit.unwrap_or(50),
                            cursor.as_deref(),
                        )
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::WebhookFlush { retry_dead } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    // The daemon route flushes and signals its worker.
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug)],
                        Vec::new(),
                        Some(json!({"retry_dead": retry_dead})),
                    );
                    proxy_outcome(&client, Operation::WebhookFlush, args).await
                }
                Backend::Direct(path) => {
                    let resp = direct_call(g, |s| s.flush_webhooks(audit(g), &slug, *retry_dead))?;
                    let queued = resp.body["data"]["queued"].clone();
                    // Direct flush also drains due rows in-process.
                    let store = Arc::new(crate::backend::open_store(&path)?);
                    let cfg = WebhookConfig::default();
                    let client = build_webhook_client(&cfg)
                        .map_err(|_| CliError::internal("internal error"))?;
                    let batch_size = cfg.batch_size.max(1);
                    loop {
                        let report = drain(&store, &slug, &client, &cfg, || {
                            i64::try_from(
                                SystemTime::now()
                                    .duration_since(UNIX_EPOCH)
                                    .map(|d| d.as_secs())
                                    .unwrap_or(0),
                            )
                            .unwrap_or(i64::MAX)
                        })
                        .await
                        .map_err(|e| CliError::from_store(&e))?;
                        if report.sent + report.failed + report.skipped < batch_size {
                            break;
                        }
                    }
                    Ok(Outcome::new(json!({"queued": queued}), Some(slug), None))
                }
            }
        }
        Cmd::Events {
            since,
            limit,
            cursor,
            follow,
        } => {
            let slug = require_project(g)?;
            if *follow {
                return run_follow(g, &slug, since).await;
            }
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    query_push(&mut q, "since", since);
                    query_limit(&mut q, limit);
                    query_push(&mut q, "cursor", cursor);
                    let args = client_args(g, false, &[("slug", slug)], q, None);
                    proxy_outcome(&client, Operation::EventList, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_events(&slug, since.as_deref(), *limit, cursor.as_deref())
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::Export { spec, out } => {
            let slug = require_project(g)?;
            run_export(g, &slug, spec, out).await
        }
    }
}

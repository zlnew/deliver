//! Runtime selection (the CLI contract section 1): offline-first direct
//! SQLite by default, explicit `--server` proxy over the shared REST
//! client. Proxy mode never opens, creates, or falls back to the local
//! DB; directory creation happens only where the caller asks for it
//! (init/serve).
use crate::args::{CliError, Globals};
use novalit_core::types::ActorSource;
use novalit_server::client::{Args as ClientArgs, Client, ClientConfig, Operation, Reply, Source};
use novalit_store::{Audit, Store, StoreError};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// One uniform result for every data verb, in both runtime modes:
/// the payload plus the envelope meta (`project`, `next_cursor`)
/// exactly as the REST contract carries them, and an optional
/// pre-rendered human rendering. `silent` marks commands that already
/// emitted their own stdout (follow streams, raw Markdown export).
pub struct Outcome {
    pub data: Value,
    pub project: Option<String>,
    pub next_cursor: Option<String>,
    pub human: Option<String>,
    pub silent: bool,
}

impl Outcome {
    pub fn new(data: Value, project: Option<String>, next_cursor: Option<String>) -> Self {
        let human = humanize(&data);
        Self {
            data,
            project,
            next_cursor,
            human: Some(human),
            silent: false,
        }
    }
    pub fn silent() -> Self {
        Self {
            data: Value::Null,
            project: None,
            next_cursor: None,
            human: None,
            silent: true,
        }
    }
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_default()
}

fn proof_line(row: &Value, key: &str, label: &str) -> String {
    let state = match text(row, "proof") {
        "PROVEN" => "proven",
        "FAILED" => "failed",
        _ => "no proof yet",
    };
    format!("{} {state} {}", text(row, key), text(row, label))
}

fn list_line(name: &str, row: &Value) -> String {
    let fields: &[&str] = match name {
        "tasks" => &["task_key", "state", "title"],
        "projects" => &["slug", "name"],
        "webhooks" => &["wh_key", "url"],
        "outbox" => &["wh_key", "status", "event_id"],
        "attestations" => &["att_key", "status", "ac_key", "attestor"],
        "items" => &["attention_key", "status", "task_key", "task_title"],
        "grants" => &["grant_key", "mode", "task_key"],
        "events" => &["event_id", "type", "entity_key"],
        "criteria" => return proof_line(row, "ac_key", "description"),
        "reqs" => return proof_line(row, "req_key", "title"),
        "specs" => {
            return format!(
                "{} {} {} of {} proven {}",
                text(row, "spec_key"),
                text(row, "status"),
                row["proven"]["done"],
                row["proven"]["total"],
                text(row, "title")
            );
        }
        _ => return String::new(),
    };
    fields
        .iter()
        .map(|k| text(row, k))
        .collect::<Vec<_>>()
        .join(" ")
}

fn show_proposal(lines: &mut Vec<String>, data: &Value) {
    let proposal = &data["proposal"];
    if let Some(state) = proposal["state"].as_str() {
        let mut line = format!("Revision {} {state}", data["rev"]);
        if let Some(actor) = proposal["by"].as_str() {
            line.push_str(&format!(" by {actor}"));
        }
        if let Some(words) = proposal["words"].as_str() {
            line.push_str(&format!(": {words}"));
        }
        lines.push(line);
    }
}

fn humanize(data: &Value) -> String {
    let scalar = |v: &Value| -> Option<String> {
        match v {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            Value::Bool(b) => Some(b.to_string()),
            _ => None,
        }
    };
    if let Some(obj) = data.as_object() {
        if let (Some(task), Some(state)) = (data["task_key"].as_str(), data["state"].as_str()) {
            let mut lines = vec![format!("task_key: {task}\nstate: {state}")];
            for question in data["questions"].as_array().into_iter().flatten() {
                lines.push(format!(
                    "Question from {}: {}",
                    text(question, "by"),
                    text(question, "text")
                ));
                if let Some(answer) = question["answer"].as_str() {
                    lines.push(format!("Answer: {answer}"));
                }
            }
            for check in data["checks"].as_array().into_iter().flatten() {
                let mut line = format!(
                    "{} {} {}",
                    text(check, "ac_key"),
                    text(check, "status"),
                    text(check, "description")
                );
                let result = &check["result"];
                if let Some(sender) = result["attestor"].as_str() {
                    line.push_str(&format!(" (sent by {sender})"));
                    if result["by_worker"] == true {
                        line.push_str(" (the same name did the work)");
                    }
                }
                lines.push(line);
            }
            return lines.join("\n");
        }
        for name in [
            "projects",
            "specs",
            "tasks",
            "attestations",
            "items",
            "grants",
            "events",
            "webhooks",
            "outbox",
            "reqs",
            "criteria",
        ] {
            if let Some(Value::Array(rows)) = obj.get(name) {
                let mut lines = vec![];
                if name == "reqs" {
                    show_proposal(&mut lines, data);
                }
                if name == "items" {
                    for q in data["questions"].as_array().into_iter().flatten() {
                        lines.push(format!(
                            "{} question from {}: {}",
                            text(q, "task_key"),
                            text(q, "by"),
                            text(q, "text")
                        ));
                    }
                    for plan in data["plans"].as_array().into_iter().flatten() {
                        lines.push(format!(
                            "{} proposed revision {} {}",
                            text(plan, "spec_key"),
                            plan["rev"],
                            text(plan, "title")
                        ));
                    }
                }
                for row in rows {
                    lines.push(list_line(name, row));
                    if name == "specs" {
                        show_proposal(&mut lines, row);
                    }
                    if name == "reqs" && data.get("proven").is_some() {
                        for ac in row["criteria"].as_array().into_iter().flatten() {
                            lines.push(format!("  {}", list_line("criteria", ac)));
                        }
                    }
                }
                return lines.join("\n");
            }
        }
        let mut lines = Vec::new();
        for (key, value) in obj {
            if let Some(text) = scalar(value) {
                lines.push(format!("{key}: {text}"));
            }
        }
        return lines.join("\n");
    }
    scalar(data).unwrap_or_default()
}

/// Audit labels for direct mode: actor from globals, CLI source, and
/// the idempotency key (validated by the store replay guard exactly
/// as the server validates the header).
pub fn audit<'a>(g: &'a Globals) -> Audit<'a> {
    Audit {
        actor: &g.actor,
        source: ActorSource::Cli,
        key: g.idempotency_key.as_deref(),
    }
}

/// The active project slug for project-scoped verbs.
pub fn require_project(g: &Globals) -> Result<String, CliError> {
    match &g.project {
        Some(p) if !p.trim().is_empty() => Ok(p.clone()),
        _ => Err(CliError::validation(
            "missing project; use --project or NOVALIT_PROJECT",
        )),
    }
}

/// Build shared-client arguments. The idempotency key is attached
/// only to mutating operations, per the client contract.
pub fn client_args(
    g: &Globals,
    mutating: bool,
    path: &[(&'static str, String)],
    query: Vec<(&'static str, String)>,
    body: Option<Value>,
) -> ClientArgs {
    ClientArgs {
        path: path
            .iter()
            .map(|(k, v)| (*k, v.clone()))
            .collect::<BTreeMap<_, _>>(),
        query,
        body,
        idempotency_key: if mutating {
            g.idempotency_key.clone()
        } else {
            None
        },
    }
}

fn meta_text(meta: &Value, name: &str) -> Option<String> {
    meta.get(name).and_then(Value::as_str).map(str::to_string)
}

/// Run one operation through the daemon proxy and map its reply to
/// the common outcome (data + envelope meta).
pub async fn proxy_outcome(
    client: &Client,
    op: Operation,
    args: ClientArgs,
) -> Result<Outcome, CliError> {
    match client.call(op, args).await {
        Ok(Reply::Json { data, meta, .. }) => Ok(Outcome::new(
            data,
            meta_text(&meta, "project"),
            meta_text(&meta, "next_cursor"),
        )),
        Ok(Reply::Markdown(_) | Reply::Light(_)) => {
            Err(CliError::internal("invalid daemon response"))
        }
        Err(e) => Err(CliError::from_client(&e)),
    }
}

/// Map a store write response (already a full envelope) to an outcome.
pub fn outcome_from_response(resp: &novalit_store::Response) -> Outcome {
    let data = resp.body.get("data").cloned().unwrap_or(Value::Null);
    let meta = resp.body.get("meta").cloned().unwrap_or(Value::Null);
    Outcome::new(
        data,
        meta_text(&meta, "project"),
        meta_text(&meta, "next_cursor"),
    )
}

/// Map a store list envelope to an outcome, hoisting cursor/project
/// out of meta exactly like the REST list routes do.
pub fn outcome_from_list(envelope: Value) -> Result<Outcome, CliError> {
    let meta = envelope.get("meta").cloned().unwrap_or(Value::Null);
    match envelope.get("data").cloned() {
        Some(data) => Ok(Outcome::new(
            data,
            meta_text(&meta, "project"),
            meta_text(&meta, "next_cursor"),
        )),
        None => Err(CliError::internal("database error")),
    }
}

/// Map a directly-read detail value to an outcome. `project` is the
/// project the verb was scoped to (the store projection carries the
/// slug, and the REST detail routes stamp it into meta).
pub fn outcome_from_detail(data: Value, project: Option<String>) -> Outcome {
    Outcome::new(data, project, None)
}

/// Open the direct store and run one store command with bounded
/// Busy retries, mirroring the REST blocking boundary (5 s budget,
/// 2 ms doubling to a 50 ms cap). Only Busy is retried.
pub fn direct_call<T, F>(g: &Globals, mut work: F) -> Result<T, CliError>
where
    F: FnMut(&Store) -> Result<T, StoreError>,
{
    let store = open_store(&g.db_path)?;
    let start = std::time::Instant::now();
    let budget = Duration::from_secs(5);
    let mut delay = Duration::from_millis(2);
    loop {
        match work(&store) {
            Ok(value) => return Ok(value),
            Err(StoreError::Busy) => {
                let elapsed = start.elapsed();
                if elapsed >= budget {
                    return Err(CliError::from_store(&StoreError::Busy));
                }
                std::thread::sleep(delay.min(budget - elapsed));
                delay = (delay * 2).min(Duration::from_millis(50));
            }
            Err(e) => return Err(CliError::from_store(&e)),
        }
    }
}

/// Split a comma-separated CLI list value. Entries are trimmed;
/// validation of each entry belongs to the store/route layer so both
/// modes reject identically.
pub fn split_csv(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(|part| part.trim().to_string())
        .collect()
}

/// Percent-encode one URI path segment (unreserved set).
pub fn encode_segment(value: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push('%');
            out.push(char::from(HEX[(b >> 4) as usize]));
            out.push(char::from(HEX[(b & 15) as usize]));
        }
    }
    out
}

pub enum Backend {
    Direct(PathBuf),
    Proxy(Client),
}

pub fn xdg_data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local/share"))
        })
}

pub fn open_store(path: &Path) -> Result<Store, CliError> {
    Store::open(path).map_err(|e| CliError::from_store(&e))
}

pub fn proxy_client(g: &Globals) -> Result<Client, CliError> {
    Client::new(proxy_config(g)?).map_err(|e| CliError::from_client(&e))
}

pub fn proxy_config(g: &Globals) -> Result<ClientConfig, CliError> {
    let server = match &g.server {
        Some(s) => s.clone(),
        None => return Err(CliError::validation("missing server URL")),
    };
    Ok(ClientConfig {
        base_url: server,
        token: g.token.clone(),
        actor: Some(g.actor.clone()),
        source: Source::Cli,
        timeout: Duration::from_secs(5),
    })
}

/// Select the runtime for data commands. Direct mode only records the
/// resolved path; opening is left to the command so that `doctor` does
/// not create directories and proxy mode never touches the local DB.
pub fn select_backend(g: &Globals) -> Result<Backend, CliError> {
    if g.server.is_some() {
        Ok(Backend::Proxy(proxy_client(g)?))
    } else {
        Ok(Backend::Direct(g.db_path.clone()))
    }
}

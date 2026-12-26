//! Fallible clap parsing, global flags and env precedence (the CLI contract
//! sections 1-3): flags > env > defaults; explicit --db conflicts with
//! --server; init/serve reject --server; JSON wins over quiet downstream.
use crate::backend::xdg_data_home;
use axum::http::uri::Authority;
use clap::error::ErrorKind;
use clap::parser::ValueSource;
use clap::{Arg, ArgAction, ArgMatches, Command};
use novalit_server::client::ClientError;
use novalit_store::StoreError;
use std::ffi::OsString;
use std::path::PathBuf;

/// Sanitized CLI failure: a stable code, a static-ish message and the
/// deterministic exit code from the 01 contract table. Never carries raw
/// SQLite text, transport details, or secrets.
#[derive(Debug)]
pub struct CliError {
    pub code: &'static str,
    pub message: String,
    pub exit: u8,
    pub details: Option<serde_json::Value>,
}

impl CliError {
    pub fn validation(message: &str) -> Self {
        Self {
            code: "VALIDATION_ERROR",
            message: message.to_string(),
            exit: 2,
            details: None,
        }
    }
    pub fn internal(message: &str) -> Self {
        Self {
            code: "INTERNAL_ERROR",
            message: message.to_string(),
            exit: 1,
            details: None,
        }
    }
    pub fn conflict() -> Self {
        Self {
            code: "CONFLICT",
            message: "conflict".to_string(),
            exit: 6,
            details: None,
        }
    }
    pub fn artifact_hash_mismatch() -> Self {
        Self {
            code: "ARTIFACT_HASH_MISMATCH",
            message: "artifact hash mismatch".to_string(),
            exit: 6,
            details: None,
        }
    }
    pub fn from_store(err: &StoreError) -> Self {
        match err {
            StoreError::InvalidLight(message) => Self::validation(message),
            StoreError::DamagedLight => Self::internal(novalit_core::light::DAMAGED),
            StoreError::InvalidCopy => Self {
                details: Some(serde_json::json!({"field":"artifact_text","limit_bytes":262144})),
                ..Self::validation("invalid artifact text file")
            },
            StoreError::Validation => Self::validation("validation failed"),
            StoreError::NotFound => Self {
                code: "NOT_FOUND",
                message: "not found".to_string(),
                exit: 5,
                details: None,
            },
            StoreError::ConfirmRequired => Self {
                code: "CONFIRM_REQUIRED",
                message: "confirmation required".to_string(),
                exit: 4,
                details: None,
            },
            StoreError::ReplacedDraft(rev) => Self {
                code: "INVALID_TRANSITION",
                message: err.to_string(),
                exit: 6,
                details: Some(serde_json::json!({"replacement_rev":rev})),
            },
            StoreError::ApproveInstead | StoreError::OpenQuestion => Self {
                code: "INVALID_TRANSITION",
                message: err.to_string(),
                exit: 6,
                details: None,
            },
            StoreError::InvalidTransition => Self {
                code: "INVALID_TRANSITION",
                message: "invalid state transition".to_string(),
                exit: 6,
                details: None,
            },
            StoreError::SpecNotApproved => Self {
                code: "SPEC_NOT_APPROVED",
                message: "spec not approved".to_string(),
                exit: 6,
                details: None,
            },
            StoreError::CopyMismatch {
                field,
                expected,
                received,
            } => Self {
                details: Some(
                    serde_json::json!({"field":field,"expected":expected,"received":received}),
                ),
                ..Self::artifact_hash_mismatch()
            },
            StoreError::ArtifactHashMismatch => Self::artifact_hash_mismatch(),
            StoreError::IdempotencyConflict => Self {
                code: "IDEMPOTENCY_CONFLICT",
                message: "idempotency conflict".to_string(),
                exit: 6,
                details: None,
            },
            StoreError::Conflict | StoreError::Busy => Self {
                code: "CONFLICT",
                message: "conflict".to_string(),
                exit: 6,
                details: None,
            },
            StoreError::Archived => Self {
                code: "CONFLICT",
                message: "project archived".to_string(),
                exit: 6,
                details: None,
            },
            _ => Self::internal("database error"),
        }
    }
    pub fn from_client(err: &ClientError) -> Self {
        // ClientError::code()/exit_code() are the contract mapping; the
        // message is rebuilt statically because API fields are untrusted
        // and may echo secrets (see novalit-server client.rs).
        let (code, exit) = (err.code(), err.exit_code());
        if code == "INVALID_TRANSITION"
            && let ClientError::Api { message, .. } = err
            && *message == StoreError::ApproveInstead.to_string()
        {
            return Self::from_store(&StoreError::ApproveInstead);
        }
        let message = match code {
            "VALIDATION_ERROR" => "invalid arguments",
            "UNAUTHORIZED" => "unauthorized",
            "CONFIRM_REQUIRED" => "confirmation required",
            "NOT_FOUND" => "not found",
            "CONFLICT" => "conflict",
            "INVALID_TRANSITION" => "invalid state transition",
            "SPEC_NOT_APPROVED" => "spec not approved",
            "ARTIFACT_HASH_MISMATCH" => "artifact hash mismatch",
            "IDEMPOTENCY_CONFLICT" => "idempotency conflict",
            "DAEMON_UNREACHABLE" => "daemon unreachable",
            _ => "internal error",
        };
        Self {
            // `code` borrows from the reused static table in ClientError
            // for the known codes; unknown codes are not echoed.
            code: static_code(code),
            message: err
                .replacement_message()
                .unwrap_or_else(|| message.to_string()),
            exit,
            details: err.safe_details(),
        }
    }
}

fn static_code(code: &str) -> &'static str {
    match code {
        "VALIDATION_ERROR" => "VALIDATION_ERROR",
        "UNAUTHORIZED" => "UNAUTHORIZED",
        "CONFIRM_REQUIRED" => "CONFIRM_REQUIRED",
        "NOT_FOUND" => "NOT_FOUND",
        "CONFLICT" => "CONFLICT",
        "INVALID_TRANSITION" => "INVALID_TRANSITION",
        "SPEC_NOT_APPROVED" => "SPEC_NOT_APPROVED",
        "ARTIFACT_HASH_MISMATCH" => "ARTIFACT_HASH_MISMATCH",
        "IDEMPOTENCY_CONFLICT" => "IDEMPOTENCY_CONFLICT",
        "DAEMON_UNREACHABLE" => "DAEMON_UNREACHABLE",
        _ => "INTERNAL_ERROR",
    }
}

#[derive(Debug, Clone)]
pub struct Globals {
    // db_explicit/idempotency_key are consumed by resolve() today and
    // by the later data verbs (TASK-025) tomorrow; kept on the struct
    // so the resolved shell state is complete in one place.
    pub db_path: PathBuf,
    #[allow(dead_code)]
    pub db_explicit: bool,
    pub server: Option<String>,
    pub token: Option<String>,
    pub project: Option<String>,
    pub json: bool,
    pub quiet: bool,
    pub actor: String,
    #[allow(dead_code)]
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone)]
pub struct HttpOptions {
    pub bind: Option<String>,
    pub public_hosts: Vec<Authority>,
}

fn public_host_arg() -> Arg {
    opt_arg("public-host", "public-host", "host[:port]",
        "Trusted HTTPS proxy authority; repeatable, requires a token [env: NOVALIT_PUBLIC_HOST, comma-separated]")
        .display_order(100)
        .action(ArgAction::Append)
}

#[test]
fn req_dlv_018_ac_dlv_018_public_host_stops_at_token_flag() {
    let err = build_cli()
        .try_get_matches_from(["novalit", "serve", "--public-host", "--token", "canary"])
        .unwrap_err();
    assert!(
        err.to_string()
            .contains("a value is required for '--public-host")
    );
}

fn public_host(value: &str) -> Result<Authority, CliError> {
    let invalid = || CliError::validation("invalid public host");
    if value.is_empty() || value.starts_with('-') || value.contains(['@', '*', ',']) {
        return Err(invalid());
    }
    let authority = value.parse::<Authority>().map_err(|_| invalid())?;
    let host = authority.host();
    if let Some(ip) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        ip.parse::<std::net::Ipv6Addr>().map_err(|_| invalid())?;
    } else if host.is_empty() || host.contains(['[', ']']) {
        return Err(invalid());
    }
    // Authority can parse successfully even when its port isn't a u16.
    let suffix = &value[host.len()..];
    if !suffix.is_empty() {
        let port = suffix.strip_prefix(':').ok_or_else(invalid)?;
        if !port.bytes().all(|b| b.is_ascii_digit()) || port.parse::<u16>().is_err() {
            return Err(invalid());
        }
    }
    Ok(authority)
}

fn http_options(matches: &ArgMatches) -> Result<HttpOptions, CliError> {
    let public_hosts = if let Some(values) = matches.get_many::<String>("public-host") {
        values.map(|s| public_host(s)).collect::<Result<_, _>>()?
    } else {
        match std::env::var("NOVALIT_PUBLIC_HOST") {
            Ok(list) => list
                .split(',')
                .map(|s| public_host(s.trim()))
                .collect::<Result<_, _>>()?,
            Err(std::env::VarError::NotPresent) => Vec::new(),
            Err(_) => return Err(CliError::validation("invalid public host")),
        }
    };
    Ok(HttpOptions {
        bind: get_str(matches, "bind"),
        public_hosts,
    })
}

#[derive(Debug, Clone)]
pub enum CommandKind {
    Init(Option<PathBuf>),
    Doctor,
    McpStdio,
    McpHttp(HttpOptions),
    Serve {
        http: HttpOptions,
        no_ui: bool,
        no_webhooks: bool,
    },
    Intent(crate::intent::Cmd),
    Work(crate::work::Cmd),
    Ledger(crate::ledger::Cmd),
}

pub fn build_cli() -> Command {
    let global = |arg: Arg| arg.global(true);
    Command::new("novalit")
        .version(env!("CARGO_PKG_VERSION"))
        .about("NovaLit task tracking")
        .subcommand_required(true)
        .arg(global(
            Arg::new("db")
                .long("db")
                .value_name("PATH")
                .help("SQLite database file path [env: NOVALIT_DB]"),
        ))
        .arg(global(
            Arg::new("server")
                .long("server")
                .value_name("URL")
                .help("Route commands via daemon REST API [env: NOVALIT_SERVER]"),
        ))
        .arg(global(
            Arg::new("token")
                .long("token")
                .value_name("SECRET")
                .help("Bearer token for --server [env: NOVALIT_TOKEN]"),
        ))
        .arg(global(
            Arg::new("project")
                .long("project")
                .value_name("SLUG")
                .help("Active project slug [env: NOVALIT_PROJECT]"),
        ))
        .arg(global(
            Arg::new("json")
                .long("json")
                .action(ArgAction::SetTrue)
                .help("Emit machine-readable JSON envelope on stdout [env: NOVALIT_JSON]"),
        ))
        .arg(global(
            Arg::new("idempotency-key")
                .long("idempotency-key")
                .value_name("KEY")
                .help("Idempotency key for mutating commands"),
        ))
        .arg(global(
            Arg::new("actor")
                .long("actor")
                .value_name("NAME")
                .help("Recorded actor name [env: NOVALIT_ACTOR; default: $USER/local]"),
        ))
        .arg(global(
            Arg::new("quiet")
                .short('q')
                .long("quiet")
                .action(ArgAction::SetTrue)
                .help("Suppress non-essential human output"),
        ))
        .subcommand(
            Command::new("init")
                .about("Create/migrate the SQLite DB (idempotent)")
                .arg(opt_arg(
                    "from",
                    "from",
                    "PATH",
                    "Copy an old database into a new file",
                )),
        )
        .subcommand(Command::new("doctor").about("Check DB integrity and diagnostics"))
        .subcommand(
            Command::new("serve")
                .about("Serve the REST API and embedded UI over HTTP")
                .arg(
                    Arg::new("bind")
                        .long("bind")
                        .value_name("ADDR")
                        .help("Socket address to bind [default: 127.0.0.1:7420]"),
                )
                .arg(
                    Arg::new("no-ui")
                        .long("no-ui")
                        .action(ArgAction::SetTrue)
                        .help("Disable the embedded web UI"),
                )
                .arg(
                    Arg::new("no-webhooks")
                        .long("no-webhooks")
                        .action(ArgAction::SetTrue)
                        .help("Disable the background webhook worker"),
                )
                .arg(public_host_arg()),
        )
        .subcommand(
            Command::new("mcp")
                .about("Serve the Model Context Protocol")
                .subcommand_required(true)
                .subcommand(
                    Command::new("stdio")
                        .about("Use stdin/stdout (local or proxy; --project restricts access)"),
                )
                .subcommand(
                    Command::new("http")
                        .about("Serve /mcp over Streamable HTTP")
                        .arg(public_host_arg())
                        .arg(opt_arg(
                            "bind",
                            "bind",
                            "ADDR",
                            "Socket address to bind [default: 127.0.0.1:7421]",
                        )),
                ),
        )
        .subcommand(crate::intent::project_command())
        .subcommand(crate::intent::spec_command())
        .subcommand(crate::intent::req_command())
        .subcommand(crate::intent::ac_command())
        .subcommand(crate::work::task_command())
        .subcommand(crate::work::attest_command())
        .subcommand(
            Command::new("light")
                .about("Read the text or save the light of a result")
                .arg(pos_arg("att_key", "ATT-XXX", "Result key"))
                .arg(opt_arg(
                    "out",
                    "out",
                    "FILE",
                    "Save text or a picture to a new file",
                )),
        )
        .subcommand(crate::ledger::attention_command())
        .subcommand(crate::ledger::grant_command())
        .subcommand(crate::ledger::webhook_command())
        .subcommand(crate::ledger::events_command())
        .subcommand(crate::ledger::export_command())
}

pub fn is_help_or_version(err: &clap::Error) -> bool {
    matches!(
        err.kind(),
        ErrorKind::DisplayHelp | ErrorKind::DisplayVersion
    )
}

/// True when the raw argv or NOVALIT_JSON requests JSON mode. Used to
/// render usage errors as a JSON envelope even when clap rejects parsing.
pub fn json_requested(argv: &[OsString]) -> bool {
    if argv.iter().any(|a| {
        let s = a.to_string_lossy();
        s == "--json" || s.starts_with("--json=")
    }) {
        return true;
    }
    matches!(parse_json_env(), Ok(Some(true)))
}

fn parse_json_env() -> Result<Option<bool>, CliError> {
    match std::env::var("NOVALIT_JSON") {
        Err(_) => Ok(None),
        Ok(v) => match v.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => Ok(Some(true)),
            "0" | "false" | "no" | "off" | "" => Ok(Some(false)),
            _ => Err(CliError::validation("invalid NOVALIT_JSON value")),
        },
    }
}

fn env_nonempty(name: &str) -> Option<String> {
    match std::env::var(name) {
        Ok(v) if !v.is_empty() => Some(v),
        _ => None,
    }
}

fn from_command_line(matches: &ArgMatches, id: &str) -> bool {
    matches.value_source(id) == Some(ValueSource::CommandLine)
}

pub fn resolve(matches: &ArgMatches) -> Result<(Globals, CommandKind), CliError> {
    let (name, sub) = match matches.subcommand() {
        Some(pair) => pair,
        None => return Err(CliError::validation("missing subcommand")),
    };
    for key in [
        "DB",
        "SERVER",
        "TOKEN",
        "PROJECT",
        "ACTOR",
        "JSON",
        "PUBLIC_HOST",
    ] {
        let old = format!("DELIVER_{key}");
        let new = format!("NOVALIT_{key}");
        if std::env::var_os(&old).is_some() && std::env::var_os(&new).is_none() {
            return Err(CliError::validation(&format!("Replace {old} with {new}.")));
        }
    }
    // Global args are readable from the subcommand matches as well.
    let get = |id: &str| -> Option<String> { matches.get_one::<String>(id).cloned() };
    let db_flag = get("db");
    let db_explicit = from_command_line(matches, "db") && db_flag.is_some();
    let server = get("server").or_else(|| env_nonempty("NOVALIT_SERVER"));
    let token = get("token").or_else(|| env_nonempty("NOVALIT_TOKEN"));
    let project = get("project").or_else(|| env_nonempty("NOVALIT_PROJECT"));
    let json = matches.get_flag("json") || matches!(parse_json_env()?, Some(true));
    let actor = match get("actor") {
        Some(a) => a,
        None => match env_nonempty("NOVALIT_ACTOR") {
            Some(a) => a,
            None => match env_nonempty("USER") {
                Some(a) => a,
                None => "local".to_string(),
            },
        },
    };
    let kind = match name {
        "init" => CommandKind::Init(sub.get_one::<String>("from").map(PathBuf::from)),
        "doctor" => CommandKind::Doctor,
        "mcp" => match sub.subcommand() {
            Some(("stdio", _)) => CommandKind::McpStdio,
            Some(("http", m)) => CommandKind::McpHttp(http_options(m)?),
            _ => return Err(CliError::validation("missing MCP transport")),
        },
        "serve" => CommandKind::Serve {
            http: http_options(sub)?,
            no_ui: sub.get_flag("no-ui"),
            no_webhooks: sub.get_flag("no-webhooks"),
        },
        "project" | "spec" | "req" | "ac" => CommandKind::Intent(crate::intent::parse(name, sub)?),
        "task" | "attest" | "light" => CommandKind::Work(crate::work::parse(name, sub)?),
        "attention" | "grant" | "webhook" | "events" | "export" => {
            CommandKind::Ledger(crate::ledger::parse(name, sub)?)
        }
        _ => return Err(CliError::validation("unknown subcommand")),
    };
    if db_explicit && server.is_some() {
        return Err(CliError::validation(
            "conflicting --db and --server options",
        ));
    }
    if matches!(
        kind,
        CommandKind::Init(_) | CommandKind::Serve { .. } | CommandKind::McpHttp(_)
    ) && server.is_some()
    {
        return Err(CliError::validation(
            "--server is not allowed for this command",
        ));
    }
    // The XDG default is only required when a local DB will actually be
    // opened; proxy mode (and commands rejected above) must not depend
    // on HOME being set.
    let db_path = if let Some(path) = db_flag.or_else(|| env_nonempty("NOVALIT_DB")) {
        PathBuf::from(path)
    } else if server.is_some() {
        PathBuf::new()
    } else {
        let root = xdg_data_home().ok_or_else(|| {
            CliError::internal("cannot determine database path; set --db or NOVALIT_DB")
        })?;
        let path = root.join("novalit/novalit.db");
        let old = root.join("deliver/deliver.db");
        if !matches!(kind, CommandKind::Init(Some(_))) && !path.exists() && old.is_file() {
            let raw = old.to_string_lossy();
            let arg = if raw
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/._-".contains(&c))
            {
                raw.into_owned()
            } else {
                format!("'{}'", raw.replace('\'', "'\\''"))
            };
            return Err(CliError::validation(&format!(
                "Found the old Deliver database. Stop Deliver, then run:\nnovalit init --from {arg}\nUse --db <path> to start with an empty database."
            )));
        }
        path
    };
    Ok((
        Globals {
            db_path,
            db_explicit,
            server,
            token,
            project,
            json,
            quiet: matches.get_flag("quiet"),
            actor,
            idempotency_key: get("idempotency-key"),
        },
        kind,
    ))
}

// -- Shared builders/readers for the TASK-025 data-verb modules. -----

pub(crate) fn pos_arg(id: &'static str, value_name: &'static str, help: &'static str) -> Arg {
    Arg::new(id)
        .value_name(value_name)
        .required(true)
        .help(help)
}

pub(crate) fn opt_arg(
    id: &'static str,
    long: &'static str,
    value_name: &'static str,
    help: &'static str,
) -> Arg {
    Arg::new(id).long(long).value_name(value_name).help(help)
}

pub(crate) fn req_arg(
    id: &'static str,
    long: &'static str,
    value_name: &'static str,
    help: &'static str,
) -> Arg {
    opt_arg(id, long, value_name, help).required(true)
}

pub(crate) fn flag_arg(id: &'static str, long: &'static str, help: &'static str) -> Arg {
    Arg::new(id)
        .long(long)
        .action(ArgAction::SetTrue)
        .help(help)
}

pub(crate) fn confirm_arg() -> Arg {
    flag_arg("confirm", "confirm", "Confirm the action")
}

pub(crate) fn limit_arg() -> Arg {
    opt_arg("limit", "limit", "N", "Page size (1-200)").value_parser(clap::value_parser!(u16))
}

pub(crate) fn cursor_arg() -> Arg {
    opt_arg("cursor", "cursor", "CURSOR", "Opaque paging cursor")
}

pub(crate) fn get_str(matches: &ArgMatches, id: &str) -> Option<String> {
    matches.get_one::<String>(id).cloned()
}

pub(crate) fn get_req_str(matches: &ArgMatches, id: &str) -> Result<String, CliError> {
    get_str(matches, id).ok_or_else(|| CliError::validation("invalid arguments"))
}

pub fn query_push(
    query: &mut Vec<(&'static str, String)>,
    name: &'static str,
    value: &Option<String>,
) {
    if let Some(v) = value {
        query.push((name, v.clone()));
    }
}

pub fn query_limit(query: &mut Vec<(&'static str, String)>, limit: &Option<u16>) {
    if let Some(n) = limit {
        query.push(("limit", n.to_string()));
    }
}

//! Work verbs (the CLI contract sections 4.5-4.6): tasks, the
//! `dispatch` alias and attestations. Proxy shaping for attest and
//! evaluate mirrors the REST route projections so direct and proxy
//! envelopes are identical.
use crate::args::{
    CliError, Globals, confirm_arg, cursor_arg, flag_arg, get_req_str, get_str, limit_arg, opt_arg,
    pos_arg, query_limit, query_push, req_arg,
};
use crate::backend::{
    Backend, Outcome, audit, client_args, direct_call, outcome_from_detail, outcome_from_list,
    outcome_from_response, proxy_outcome, require_project, select_backend, split_csv,
};
use clap::{Arg, ArgAction, ArgMatches, Command};
use deliver_server::client::Operation;
use serde_json::{Map, Value, json};

#[derive(Debug, Clone)]
pub enum Cmd {
    TaskCreate {
        spec: String,
        rev: i64,
        title: String,
        risk: String,
        criteria: String,
        target: Option<String>,
        depends_on: Option<String>,
        description: Option<String>,
    },
    TaskList {
        state: Option<String>,
        risk: Option<String>,
        spec: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    TaskShow {
        task: String,
    },
    TaskReady {
        task: String,
    },
    TaskDispatch {
        tasks: Vec<String>,
    },
    TaskClaim {
        task: String,
        agent: Option<String>,
    },
    TaskSubmit {
        task: String,
        artifact_uri: String,
        text_file: Option<String>,
        artifact_hash: String,
        ambiguity: bool,
        note: Option<String>,
    },
    TaskFlagAmbiguity {
        task: String,
        reason: String,
    },
    TaskEvaluate {
        task: String,
    },
    TaskCancel {
        task: String,
        reason: String,
        confirm: bool,
    },
    Attest {
        task: String,
        criterion: String,
        artifact_hash: String,
        status: String,
        score: Option<f64>,
        summary: Option<String>,
        evidence_uri: Option<String>,
        attestor: Option<String>,
    },
    AttestList {
        task: String,
        include_voided: bool,
        limit: Option<u16>,
        cursor: Option<String>,
    },
}

fn rev_arg(required: bool) -> Arg {
    let a =
        opt_arg("rev", "rev", "N", "Spec revision number").value_parser(clap::value_parser!(i64));
    if required { a.required(true) } else { a }
}

pub fn task_command() -> Command {
    Command::new("task")
        .about("Manage tasks")
        .subcommand_required(true)
        .subcommand(
            Command::new("create")
                .about("Create a task pinned to an approved spec revision")
                .arg(req_arg("spec", "spec", "SPEC-XXX", "Spec key"))
                .arg(rev_arg(true))
                .arg(req_arg("title", "title", "TITLE", "Task title"))
                .arg(
                    req_arg("risk", "risk", "LEVEL", "low, medium or high")
                        .value_parser(["low", "medium", "high"]),
                )
                .arg(req_arg(
                    "criteria",
                    "criteria",
                    "AC-KEYS",
                    "Comma-separated AC keys",
                ))
                .arg(opt_arg("target", "target", "URI", "Target URI"))
                .arg(opt_arg(
                    "depends-on",
                    "depends-on",
                    "TASKS",
                    "Comma-separated dependency task keys",
                ))
                .arg(opt_arg(
                    "description",
                    "description",
                    "TEXT",
                    "Task description",
                )),
        )
        .subcommand(
            Command::new("list")
                .about("List tasks")
                .arg(opt_arg("state", "state", "STATE", "Task state filter"))
                .arg(opt_arg("risk", "risk", "LEVEL", "low, medium or high"))
                .arg(opt_arg("spec", "spec", "SPEC-XXX", "Spec key filter"))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(
            Command::new("show")
                .about("Show a task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key")),
        )
        .subcommand(
            Command::new("ready")
                .about("Move a task DRAFT -> READY")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key")),
        )
        .subcommand(dispatch_subcommand())
        .subcommand(
            Command::new("claim")
                .about("Claim a dispatched task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(opt_arg("agent", "agent", "NAME", "Claiming agent name")),
        )
        .subcommand(
            Command::new("submit")
                .about("Bind an artifact to a task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(req_arg(
                    "artifact-uri",
                    "artifact-uri",
                    "URI",
                    "Artifact URI",
                ))
                .arg(req_arg(
                    "artifact-hash",
                    "artifact-hash",
                    "HEX",
                    "Artifact SHA-256 hex digest",
                ))
                .arg(opt_arg("text-file","text-file","PATH","The text is stored with the task and shown to reviewers. Once the task is finished it cannot be deleted. Never include secrets."))
                .arg(flag_arg(
                    "ambiguity",
                    "ambiguity",
                    "Flag ambiguity (requires --note)",
                ))
                .arg(opt_arg(
                    "note",
                    "note",
                    "TEXT",
                    "Submission summary / ambiguity note",
                )),
        )
        .subcommand(
            Command::new("flag-ambiguity")
                .about("Flag ambiguity on a claimed task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(req_arg("reason", "reason", "TEXT", "Ambiguity reason")),
        )
        .subcommand(
            Command::new("evaluate")
                .about("Re-run the deterministic gate and triage policy")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key")),
        )
        .subcommand(
            Command::new("cancel")
                .about("Cancel a task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(req_arg("reason", "reason", "TEXT", "Cancellation reason"))
                .arg(confirm_arg()),
        )
}

fn dispatch_subcommand() -> Command {
    // The ambiguity flag is inert without --note; the note requirement
    // is enforced in parse() so help/tests stay on one code path.
    Command::new("dispatch")
        .about("Dispatch READY tasks (batch)")
        .arg(
            Arg::new("task_keys")
                .value_name("TASK-XXX")
                .required(true)
                .num_args(1..)
                .action(ArgAction::Append)
                .help("Task keys to dispatch, in order"),
        )
}

pub fn dispatch_command() -> Command {
    let mut c = dispatch_subcommand();
    c = c.about("Dispatch READY tasks (batch, alias of task dispatch)");
    // Replace the name: dispatch_subcommand builds "dispatch" already.
    c
}

pub fn attest_command() -> Command {
    // Submit fields are optional at the clap level so the `list`
    // subcommand can run without them; parse() requires them for the
    // submit form (identical error in both runtime modes).
    Command::new("attest")
        .about("Submit or list task attestations")
        .arg(
            Arg::new("task_key")
                .value_name("TASK-XXX")
                .required(false)
                .help("Task key"),
        )
        .arg(opt_arg(
            "criterion",
            "criterion",
            "AC-XXX",
            "Criterion AC key",
        ))
        .arg(opt_arg(
            "artifact-hash",
            "artifact-hash",
            "HEX",
            "Artifact SHA-256 hex digest",
        ))
        .arg(
            opt_arg("status", "status", "STATUS", "PASS, FAIL or BORDERLINE").value_parser([
                "PASS",
                "FAIL",
                "BORDERLINE",
            ]),
        )
        .arg(
            opt_arg("score", "score", "0..1", "Attestation score")
                .value_parser(clap::value_parser!(f64)),
        )
        .arg(opt_arg("summary", "summary", "TEXT", "Attestation summary"))
        .arg(opt_arg(
            "evidence-uri",
            "evidence-uri",
            "URI",
            "Evidence URI",
        ))
        .arg(opt_arg("attestor", "attestor", "NAME", "Attestor name"))
        .subcommand(
            Command::new("list")
                .about("List attestations for a task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(flag_arg(
                    "include-voided",
                    "include-voided",
                    "Include voided attestations",
                ))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
}

fn task_keys_of(m: &ArgMatches) -> Vec<String> {
    m.get_many::<String>("task_keys")
        .map(|values| values.cloned().collect())
        .unwrap_or_default()
}

fn required_rev(m: &ArgMatches) -> Result<i64, CliError> {
    m.get_one::<i64>("rev")
        .copied()
        .ok_or_else(|| CliError::validation("invalid arguments"))
}

pub fn parse(name: &str, m: &ArgMatches) -> Result<Cmd, CliError> {
    let cmd = match (name, m.subcommand()) {
        ("task", Some(("create", s))) => Cmd::TaskCreate {
            spec: get_req_str(s, "spec")?,
            rev: required_rev(s)?,
            title: get_req_str(s, "title")?,
            risk: get_req_str(s, "risk")?,
            criteria: get_req_str(s, "criteria")?,
            target: get_str(s, "target"),
            depends_on: get_str(s, "depends-on"),
            description: get_str(s, "description"),
        },
        ("task", Some(("list", s))) => Cmd::TaskList {
            state: get_str(s, "state"),
            risk: get_str(s, "risk"),
            spec: get_str(s, "spec"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("task", Some(("show", s))) => Cmd::TaskShow {
            task: get_req_str(s, "task_key")?,
        },
        ("task", Some(("ready", s))) => Cmd::TaskReady {
            task: get_req_str(s, "task_key")?,
        },
        ("task", Some(("dispatch", s))) => Cmd::TaskDispatch {
            tasks: task_keys_of(s),
        },
        ("task", Some(("claim", s))) => Cmd::TaskClaim {
            task: get_req_str(s, "task_key")?,
            agent: get_str(s, "agent"),
        },
        ("task", Some(("submit", s))) => {
            let ambiguity = s.get_flag("ambiguity");
            let note = get_str(s, "note");
            if ambiguity && note.as_deref().is_none_or(|n| n.trim().is_empty()) {
                return Err(CliError::validation("invalid arguments"));
            }
            Cmd::TaskSubmit {
                task: get_req_str(s, "task_key")?,
                artifact_uri: get_req_str(s, "artifact-uri")?,
                text_file: get_str(s, "text-file"),
                artifact_hash: get_req_str(s, "artifact-hash")?,
                ambiguity,
                note,
            }
        }
        ("task", Some(("flag-ambiguity", s))) => Cmd::TaskFlagAmbiguity {
            task: get_req_str(s, "task_key")?,
            reason: get_req_str(s, "reason")?,
        },
        ("task", Some(("evaluate", s))) => Cmd::TaskEvaluate {
            task: get_req_str(s, "task_key")?,
        },
        ("task", Some(("cancel", s))) => Cmd::TaskCancel {
            task: get_req_str(s, "task_key")?,
            reason: get_req_str(s, "reason")?,
            confirm: s.get_flag("confirm"),
        },
        ("dispatch", _) => Cmd::TaskDispatch {
            tasks: task_keys_of(m),
        },
        ("attest", Some(("list", s))) => Cmd::AttestList {
            task: get_req_str(s, "task_key")?,
            include_voided: s.get_flag("include-voided"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("attest", None) => {
            let task = get_str(m, "task_key")
                .filter(|v| !v.is_empty())
                .ok_or_else(|| CliError::validation("invalid arguments"))?;
            Cmd::Attest {
                task,
                criterion: get_req_str(m, "criterion")?,
                artifact_hash: get_req_str(m, "artifact-hash")?,
                status: get_req_str(m, "status")?,
                score: m.get_one::<f64>("score").copied(),
                summary: get_str(m, "summary"),
                evidence_uri: get_str(m, "evidence-uri"),
                attestor: get_str(m, "attestor"),
            }
        }
        _ => return Err(CliError::validation("invalid arguments")),
    };
    // An empty batch can only come from clap bypass; keep the store
    // guard (`dispatch_tasks` rejects empty) as the single oracle.
    if let Cmd::TaskDispatch { tasks } = &cmd
        && tasks.is_empty()
    {
        return Err(CliError::validation("invalid arguments"));
    }
    Ok(cmd)
}

/// REST `shape_attest` projection (routes/tasks.rs): applied to both
/// modes so the envelopes stay identical (idempotent on proxy data).
fn shape_attest_data(data: Value) -> Value {
    let mut shaped = Map::new();
    for field in [
        "att_key",
        "task_state",
        "missing_gates",
        "grant_key",
        "attention_key",
    ] {
        if let Some(value) = data.get(field) {
            shaped.insert(field.to_string(), value.clone());
        }
    }
    if !shaped.contains_key("missing_gates") {
        shaped.insert("missing_gates".to_string(), json!([]));
    }
    Value::Object(shaped)
}

/// REST `shape_evaluate` projection (routes/tasks.rs).
fn shape_evaluate_data(data: Value) -> Value {
    let mut shaped = Map::new();
    shaped.insert(
        "task_state".to_string(),
        data.get("task_state").cloned().unwrap_or(Value::Null),
    );
    shaped.insert(
        "decision".to_string(),
        data.get("task_state").cloned().unwrap_or(Value::Null),
    );
    shaped.insert(
        "reasons".to_string(),
        data.get("reasons").cloned().unwrap_or(json!([])),
    );
    if let Some(next_gate) = data.get("next_gate") {
        shaped.insert("next_gate".to_string(), next_gate.clone());
    }
    Value::Object(shaped)
}

fn shaped(resp_outcome: Outcome, f: fn(Value) -> Value) -> Outcome {
    let mut out = resp_outcome;
    out.data = f(out.data.clone());
    out.human = None;
    // Re-derive the human rendering from the shaped payload.
    let mut fresh = Outcome::new(
        out.data.clone(),
        out.project.clone(),
        out.next_cursor.clone(),
    );
    fresh.silent = out.silent;
    fresh
}

fn open_text_file(path: impl AsRef<std::path::Path>) -> Result<std::fs::File, CliError> {
    let invalid = || CliError::validation("invalid artifact text file");
    let mut options = std::fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // A FIFO must not block before we can inspect the handle. Regular files ignore this flag.
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(|_| invalid())?;
    if !file.metadata().map_err(|_| invalid())?.is_file() {
        return Err(invalid());
    }
    Ok(file)
}

#[test]
fn text_file_reads_the_regular_file_from_one_lookup() {
    use std::{cell::Cell, io::Read, path::Path};

    // Model a replacement between a path-based metadata check and open.
    struct SwappedPath<'a> {
        current: Cell<&'a Path>,
        replacement: &'a Path,
    }
    impl AsRef<Path> for SwappedPath<'_> {
        fn as_ref(&self) -> &Path {
            self.current.replace(self.replacement)
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("copy");
    let replacement = dir.path().join("replacement");
    std::fs::write(&original, "original").unwrap();
    std::fs::write(&replacement, "replacement").unwrap();
    let path = SwappedPath {
        current: Cell::new(&original),
        replacement: &replacement,
    };
    let mut text = String::new();
    open_text_file(path)
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    assert_eq!(text, "original");
}

pub async fn run(g: &Globals, cmd: &Cmd) -> Result<Outcome, CliError> {
    let slug = require_project(g)?;
    match cmd {
        Cmd::TaskCreate {
            spec,
            rev,
            title,
            risk,
            criteria,
            target,
            depends_on,
            description,
        } => {
            let mut item = json!({
                "title": title,
                "risk": risk,
                "ac_keys": split_csv(criteria),
            });
            if let Some(d) = description {
                item["description"] = json!(d);
            }
            if let Some(t) = target {
                item["target_uri"] = json!(t);
            }
            if let Some(deps) = depends_on {
                item["depends_on"] = json!(split_csv(deps));
            }
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let body = json!({"spec_key": spec, "rev": rev, "tasks": [item]});
                    let args = client_args(g, true, &[("slug", slug)], Vec::new(), Some(body));
                    proxy_outcome(&client, Operation::TaskPlan, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        s.plan_tasks(audit(g), &slug, spec, *rev, &[item.clone()])
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::TaskList {
            state,
            risk,
            spec,
            limit,
            cursor,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let mut q = Vec::new();
                query_push(&mut q, "state", state);
                query_push(&mut q, "risk", risk);
                query_push(&mut q, "spec_key", spec);
                query_limit(&mut q, limit);
                query_push(&mut q, "cursor", cursor);
                let args = client_args(g, false, &[("slug", slug)], q, None);
                proxy_outcome(&client, Operation::TaskList, args).await
            }
            Backend::Direct(_) => {
                let env = direct_call(g, |s| {
                    s.list_tasks(
                        &slug,
                        state.as_deref(),
                        risk.as_deref(),
                        spec.as_deref(),
                        *limit,
                        cursor.as_deref(),
                    )
                })?;
                outcome_from_list(env)
            }
        },
        Cmd::TaskShow { task } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    false,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    Vec::new(),
                    None,
                );
                proxy_outcome(&client, Operation::TaskGet, args).await
            }
            Backend::Direct(_) => {
                let data = direct_call(g, |s| s.show_task(&slug, task))?;
                Ok(outcome_from_detail(data, Some(slug)))
            }
        },
        Cmd::TaskReady { task } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    Vec::new(),
                    None,
                );
                proxy_outcome(&client, Operation::TaskReady, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| s.ready_task(audit(g), &slug, task))?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::TaskDispatch { tasks } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug)],
                    Vec::new(),
                    Some(json!({"task_keys": tasks})),
                );
                proxy_outcome(&client, Operation::TaskDispatch, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| {
                    let keys: Vec<&str> = tasks.iter().map(String::as_str).collect();
                    s.dispatch_tasks(audit(g), &slug, &keys)
                })?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::TaskClaim { task, agent } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let body = agent.as_ref().map(|a| json!({"agent_name": a}));
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    Vec::new(),
                    body,
                );
                proxy_outcome(&client, Operation::TaskClaim, args).await
            }
            Backend::Direct(_) => {
                let resp =
                    direct_call(g, |s| s.claim_task(audit(g), &slug, task, agent.as_deref()))?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::TaskSubmit {
            task,
            artifact_uri,
            text_file,
            artifact_hash,
            ambiguity,
            note,
        } => {
            let mut body = json!({
                "artifact_uri": artifact_uri,
                "artifact_hash": artifact_hash,
            });
            if *ambiguity {
                body["ambiguity"] = json!(true);
            }
            if let Some(n) = note {
                body["summary"] = json!(n);
            }
            if let Some(path) = text_file {
                use std::io::Read;
                let invalid = || CliError::validation("invalid artifact text file");
                if path == "-" {
                    return Err(invalid());
                }
                let mut bytes = Vec::new();
                open_text_file(path)?
                    .take(262145)
                    .read_to_end(&mut bytes)
                    .map_err(|_| invalid())?;
                if bytes.len() > 262144 || bytes.contains(&0) {
                    return Err(CliError::from_store(
                        &deliver_store::StoreError::InvalidCopy,
                    ));
                }
                body["artifact_text"] =
                    Value::String(String::from_utf8(bytes).map_err(|_| invalid())?);
            }
            if body.to_string().len() > 1048576 {
                return Err(CliError::validation("request body too large"));
            }
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("task_key", task.clone())],
                        Vec::new(),
                        Some(body),
                    );
                    proxy_outcome(&client, Operation::TaskSubmitArtifact, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| s.submit_artifact(audit(g), &slug, task, &body))?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::TaskFlagAmbiguity { task, reason } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    Vec::new(),
                    Some(json!({"reason": reason})),
                );
                proxy_outcome(&client, Operation::TaskFlagAmbiguity, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| s.flag_ambiguity(audit(g), &slug, task, reason))?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::TaskEvaluate { task } => {
            let outcome = match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("task_key", task.clone())],
                        Vec::new(),
                        None,
                    );
                    proxy_outcome(&client, Operation::TaskEvaluate, args).await?
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| s.evaluate_task(audit(g), &slug, task))?;
                    outcome_from_response(&resp)
                }
            };
            Ok(shaped(outcome, shape_evaluate_data))
        }
        Cmd::TaskCancel {
            task,
            reason,
            confirm,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    Vec::new(),
                    Some(json!({"reason": reason, "confirm": confirm})),
                );
                proxy_outcome(&client, Operation::TaskCancel, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| {
                    s.cancel_task(audit(g), &slug, task, reason, *confirm)
                })?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::Attest {
            task,
            criterion,
            artifact_hash,
            status,
            score,
            summary,
            evidence_uri,
            attestor,
        } => {
            let mut body = json!({
                "ac_key": criterion,
                "artifact_hash": artifact_hash,
                "status": status,
            });
            if let Some(v) = score {
                body["score"] = json!(v);
            }
            if let Some(v) = summary {
                body["summary"] = json!(v);
            }
            if let Some(v) = evidence_uri {
                body["evidence_uri"] = json!(v);
            }
            if let Some(v) = attestor {
                body["attestor"] = json!(v);
            }
            let outcome = match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("task_key", task.clone())],
                        Vec::new(),
                        Some(body),
                    );
                    proxy_outcome(&client, Operation::AttestSubmit, args).await?
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| s.attest(audit(g), &slug, task, &body))?;
                    outcome_from_response(&resp)
                }
            };
            Ok(shaped(outcome, shape_attest_data))
        }
        Cmd::AttestList {
            task,
            include_voided,
            limit,
            cursor,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let mut q: Vec<(&'static str, String)> = Vec::new();
                if *include_voided {
                    q.push(("include_voided", "true".to_string()));
                }
                query_limit(&mut q, limit);
                query_push(&mut q, "cursor", cursor);
                let args = client_args(
                    g,
                    false,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    q,
                    None,
                );
                proxy_outcome(&client, Operation::AttestList, args).await
            }
            Backend::Direct(_) => {
                let env = direct_call(g, |s| {
                    s.list_attestations(&slug, task, *include_voided, *limit, cursor.as_deref())
                })?;
                outcome_from_list(env)
            }
        },
    }
}

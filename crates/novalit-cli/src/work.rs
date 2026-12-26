use crate::args::{
    CliError, Globals, confirm_arg, cursor_arg, flag_arg, get_req_str, get_str, limit_arg, opt_arg,
    pos_arg, query_limit, query_push, req_arg,
};
use crate::backend::{
    Backend, Outcome, audit, client_args, direct_call, outcome_from_detail, outcome_from_list,
    outcome_from_response, proxy_outcome, require_project, select_backend, split_csv,
};
use clap::{Arg, ArgMatches, Command};
use novalit_server::client::Operation;
use serde_json::{Map, Value, json};

#[derive(Debug, Clone)]
pub enum Cmd {
    TaskCreate {
        spec: String,
        rev: i64,
        title: String,
        criteria: String,
        target: Option<String>,
        description: Option<String>,
    },
    TaskList {
        state: Option<String>,
        spec: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    TaskShow {
        task: String,
    },
    TaskSubmit {
        task: String,
        artifact_uri: String,
        text_file: Option<String>,
        artifact_hash: String,
        note: Option<String>,
    },
    TaskAsk {
        task: String,
        question: String,
    },
    TaskAnswer {
        task: String,
        answer: String,
        confirm: bool,
    },
    TaskAccept {
        task: String,
        comment: String,
        confirm: bool,
    },
    TaskCancel {
        task: String,
        reason: String,
        confirm: bool,
    },
    Light {
        att: String,
        out: Option<String>,
    },
    Attest {
        task: String,
        criterion: String,
        artifact_hash: String,
        status: String,
        summary: Option<String>,
        light: Option<String>,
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
                .arg(req_arg(
                    "criteria",
                    "criteria",
                    "AC-KEYS",
                    "Comma-separated AC keys",
                ))
                .arg(opt_arg("target", "target", "URI", "Target URI"))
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
                .arg(opt_arg(
                    "note",
                    "note",
                    "TEXT",
                    "Submission summary",
                )),
        )
        .subcommand(Command::new("ask").about("Ask a question that must be answered before the task can finish")
            .arg(pos_arg("task_key","TASK-XXX","Task key"))
            .arg(req_arg("question","question","TEXT","Question to ask")))
        .subcommand(Command::new("answer").about("Answer the open question")
            .arg(pos_arg("task_key","TASK-XXX","Task key"))
            .arg(req_arg("answer","answer","TEXT","Your answer"))
            .arg(confirm_arg()))
        .subcommand(
            Command::new("accept")
                .about("Accept work with missing or failed proof")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(req_arg("comment", "comment", "TEXT", "Why you accept the work"))
                .arg(confirm_arg()),
        )
        .subcommand(
            Command::new("cancel")
                .about("Cancel a task")
                .arg(pos_arg("task_key", "TASK-XXX", "Task key"))
                .arg(req_arg("reason", "reason", "TEXT", "Cancellation reason"))
                .arg(confirm_arg()),
        )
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
        .arg(opt_arg("status", "status", "STATUS", "PASS or FAIL").value_parser(["PASS", "FAIL"]))
        .arg(opt_arg("summary", "summary", "TEXT", "Attestation summary"))
        .arg(opt_arg(
            "evidence-uri",
            "evidence-uri",
            "URI",
            "Evidence URI",
        ))
        .arg(opt_arg(
            "light",
            "light",
            "PATH",
            "What you saw: a text or picture file, or - for stdin. Required for PASS. Look for secrets first",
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
            criteria: get_req_str(s, "criteria")?,
            target: get_str(s, "target"),
            description: get_str(s, "description"),
        },
        ("task", Some(("list", s))) => Cmd::TaskList {
            state: get_str(s, "state"),
            spec: get_str(s, "spec"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("task", Some(("show", s))) => Cmd::TaskShow {
            task: get_req_str(s, "task_key")?,
        },
        ("task", Some(("submit", s))) => {
            let note = get_str(s, "note");
            Cmd::TaskSubmit {
                task: get_req_str(s, "task_key")?,
                artifact_uri: get_req_str(s, "artifact-uri")?,
                text_file: get_str(s, "text-file"),
                artifact_hash: get_req_str(s, "artifact-hash")?,
                note,
            }
        }
        ("task", Some(("ask", s))) => Cmd::TaskAsk {
            task: get_req_str(s, "task_key")?,
            question: get_req_str(s, "question")?,
        },
        ("task", Some(("answer", s))) => Cmd::TaskAnswer {
            task: get_req_str(s, "task_key")?,
            answer: get_req_str(s, "answer")?,
            confirm: s.get_flag("confirm"),
        },
        ("task", Some(("accept", s))) => Cmd::TaskAccept {
            task: get_req_str(s, "task_key")?,
            comment: get_req_str(s, "comment")?,
            confirm: s.get_flag("confirm"),
        },
        ("task", Some(("cancel", s))) => Cmd::TaskCancel {
            task: get_req_str(s, "task_key")?,
            reason: get_req_str(s, "reason")?,
            confirm: s.get_flag("confirm"),
        },
        ("attest", Some(("list", s))) => Cmd::AttestList {
            task: get_req_str(s, "task_key")?,
            include_voided: s.get_flag("include-voided"),
            limit: s.get_one::<u16>("limit").copied(),
            cursor: get_str(s, "cursor"),
        },
        ("light", None) => Cmd::Light {
            att: get_req_str(m, "att_key")?,
            out: get_str(m, "out"),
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
                summary: get_str(m, "summary"),
                light: get_str(m, "light"),
                evidence_uri: get_str(m, "evidence-uri"),
                attestor: get_str(m, "attestor"),
            }
        }
        _ => return Err(CliError::validation("invalid arguments")),
    };
    Ok(cmd)
}

/// REST `shape_attest` projection (routes/tasks.rs): applied to both
/// modes so the envelopes stay identical (idempotent on proxy data).
fn shape_attest_data(data: Value) -> Value {
    let mut shaped = Map::new();
    for field in ["att_key", "task_state", "grant_key", "attention_key"] {
        if let Some(value) = data.get(field) {
            shaped.insert(field.to_string(), value.clone());
        }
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

fn read_light(path: &str) -> Result<novalit_core::light::Light, CliError> {
    use novalit_core::light::{Light, PICTURE_LIMIT};
    use std::io::Read;
    let error = || CliError::validation("Cannot read light. Use a file or - for stdin.");
    let input: Box<dyn Read> = if path == "-" {
        Box::new(std::io::stdin())
    } else {
        Box::new(open_text_file(path).map_err(|_| error())?)
    };
    let mut bytes = Vec::new();
    input
        .take(PICTURE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error())?;
    Light::from_bytes(bytes).map_err(CliError::validation)
}

fn terminal_text(text: &str) -> String {
    let mut safe = String::new();
    for c in text.chars() {
        if (c.is_control() && !matches!(c, '\n' | '\t'))
            || matches!(c,'\u{061c}'|'\u{200e}'|'\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        {
            safe.extend(c.escape_default());
        } else {
            safe.push(c);
        }
    }
    safe
}

fn write_light(copy: novalit_core::light::Light, out: Option<&str>) -> Result<(), CliError> {
    use std::io::{IsTerminal, Write};
    let error = |_| CliError::internal("Could not write the light.");
    if let Some(path) = out {
        let mut options = std::fs::File::options();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(path).map_err(|_| {
            CliError::validation("Choose a new file for --out. NovaLit will not overwrite a file.")
        })?;
        return file.write_all(&copy.bytes).map_err(error);
    }
    let text = copy
        .text()
        .ok_or_else(|| CliError::validation("This is a picture. Save it with --out FILE."))?;
    let mut stdout = std::io::stdout().lock();
    if stdout.is_terminal() {
        stdout
            .write_all(terminal_text(text).as_bytes())
            .map_err(error)
    } else {
        stdout.write_all(&copy.bytes).map_err(error)
    }
}

#[test]
fn ac_139_controls_cannot_change_the_terminal() {
    assert_eq!(
        terminal_text("é\x1b[2J\r\u{9b}\u{202e}\n"),
        "é\\u{1b}[2J\\r\\u{9b}\\u{202e}\n"
    );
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
            criteria,
            target,
            description,
        } => {
            let mut item = json!({
                "title": title,
                "ac_keys": split_csv(criteria),
            });
            if let Some(d) = description {
                item["description"] = json!(d);
            }
            if let Some(t) = target {
                item["target_uri"] = json!(t);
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
            spec,
            limit,
            cursor,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let mut q = Vec::new();
                query_push(&mut q, "state", state);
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
        Cmd::TaskSubmit {
            task,
            artifact_uri,
            text_file,
            artifact_hash,
            note,
        } => {
            let mut body = json!({
                "artifact_uri": artifact_uri,
                "artifact_hash": artifact_hash,
            });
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
                        &novalit_store::StoreError::InvalidCopy,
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
        Cmd::TaskAsk { task, question } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug), ("task_key", task.clone())],
                    Vec::new(),
                    Some(json!({"question":question})),
                );
                proxy_outcome(&client, Operation::TaskAsk, args).await
            }
            Backend::Direct(_) => Ok(outcome_from_response(&direct_call(g, |s| {
                s.ask_task(audit(g), &slug, task, question)
            })?)),
        },
        Cmd::TaskAnswer {
            task,
            answer,
            confirm,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug), ("task_key", task.clone())],
                    Vec::new(),
                    Some(json!({"answer":answer,"confirm":confirm})),
                );
                proxy_outcome(&client, Operation::TaskAnswer, args).await
            }
            Backend::Direct(_) => Ok(outcome_from_response(&direct_call(g, |s| {
                s.answer_task(audit(g), &slug, task, answer, *confirm)
            })?)),
        },
        Cmd::TaskAccept {
            task,
            comment,
            confirm,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug.clone()), ("task_key", task.clone())],
                    Vec::new(),
                    Some(json!({"comment": comment, "confirm": confirm})),
                );
                proxy_outcome(&client, Operation::TaskAccept, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| {
                    s.accept_task(audit(g), &slug, task, comment, *confirm)
                })?;
                Ok(outcome_from_response(&resp))
            }
        },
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
            summary,
            light,
            evidence_uri,
            attestor,
        } => {
            let mut body = json!({
                "ac_key": criterion,
                "artifact_hash": artifact_hash,
                "status": status,
            });
            if let Some(v) = summary {
                body["summary"] = json!(v);
            }
            if let Some(path) = light {
                body["light"] = read_light(path)?.body();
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
        Cmd::Light { att, out } => {
            let copy = match select_backend(g)? {
                Backend::Direct(_) => direct_call(g, |s| s.light(&slug, att))?,
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        false,
                        &[("slug", slug), ("att_key", att.clone())],
                        vec![],
                        None,
                    );
                    match client.call(Operation::LightGet, args).await {
                        Ok(novalit_server::client::Reply::Light(copy)) => copy,
                        Err(e) => return Err(CliError::from_client(&e)),
                        _ => return Err(CliError::internal("invalid daemon response")),
                    }
                }
            };
            write_light(copy, out.as_deref())?;
            Ok(Outcome::silent())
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

//! Intent verbs (the CLI contract sections 4.2-4.4): project,
//! spec, req and ac. Every verb runs through the shared proxy client
//! or the direct store command with identical envelopes; files are
//! hashed locally in both modes and never uploaded.
use crate::args::{
    CliError, Globals, confirm_arg, cursor_arg, get_req_str, get_str, limit_arg, opt_arg, pos_arg,
    query_limit, query_push, req_arg,
};
use crate::backend::{
    Backend, Outcome, audit, client_args, direct_call, outcome_from_detail, outcome_from_list,
    outcome_from_response, proxy_outcome, require_project, select_backend,
};
use clap::{Arg, ArgGroup, ArgMatches, Command};
use novalit_server::client::Operation;
use serde_json::{Value, json};

#[derive(Debug, Clone)]
pub enum Cmd {
    ProjectCreate {
        slug: String,
        name: String,
        description: Option<String>,
    },
    ProjectList {
        limit: Option<u16>,
        cursor: Option<String>,
    },
    ProjectShow {
        slug: String,
    },
    ProjectArchive {
        slug: String,
        confirm: bool,
    },
    SpecCreate {
        title: String,
        content: Option<String>,
        content_file: Option<String>,
    },
    SpecDraftRev {
        spec: String,
        content: Option<String>,
        content_file: Option<String>,
    },
    SpecList {
        status: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    SpecShow {
        spec: String,
        rev: Option<i64>,
    },
    SpecPropose {
        spec: String,
        rev: i64,
    },
    SpecDecide {
        spec: String,
        rev: i64,
        decision: &'static str,
        comment: String,
        confirm: bool,
    },
    SpecApprove {
        spec: String,
        rev: i64,
        confirm: bool,
        note: Option<String>,
    },
    ReqAdd {
        spec: String,
        rev: i64,
        title: String,
        body: String,
    },
    ReqRemove {
        spec: String,
        rev: i64,
        req: String,
        confirm: bool,
    },
    ReqList {
        spec: String,
        rev: Option<i64>,
    },
    AcAdd {
        req: String,
        kind: String,
        description: String,
    },
    AcList {
        spec: String,
        rev: Option<i64>,
        req: Option<String>,
    },
}

fn limit_of(m: &ArgMatches) -> Option<u16> {
    m.get_one::<u16>("limit").copied()
}
fn cursor_of(m: &ArgMatches) -> Option<String> {
    get_str(m, "cursor")
}
fn rev_of(m: &ArgMatches) -> Option<i64> {
    m.get_one::<i64>("rev").copied()
}
fn req_rev(m: &ArgMatches) -> Result<i64, CliError> {
    rev_of(m).ok_or_else(|| CliError::validation("invalid arguments"))
}

pub fn project_command() -> Command {
    Command::new("project")
        .about("Manage projects")
        .subcommand_required(true)
        .subcommand(
            Command::new("create")
                .about("Create a project")
                .arg(pos_arg("slug", "SLUG", "Project slug"))
                .arg(req_arg("name", "name", "TITLE", "Project display name"))
                .arg(opt_arg(
                    "description",
                    "description",
                    "TEXT",
                    "Project description",
                )),
        )
        .subcommand(
            Command::new("list")
                .about("List projects")
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(Command::new("show").about("Show a project").arg(pos_arg(
            "slug",
            "SLUG",
            "Project slug",
        )))
        .subcommand(
            Command::new("archive")
                .about("Archive a project")
                .arg(pos_arg("slug", "SLUG", "Project slug"))
                .arg(confirm_arg()),
        )
}

fn content_args() -> Vec<Arg> {
    vec![
        opt_arg(
            "content-file",
            "content-file",
            "PATH",
            "File holding Markdown content",
        ),
        opt_arg("content", "content", "MD", "Markdown content"),
    ]
}

pub fn spec_command() -> Command {
    let group = ArgGroup::new("content_src")
        .args(["content-file", "content"])
        .required(true);
    let revision = |name, about| {
        Command::new(name)
            .about(about)
            .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
            .arg(
                req_arg("rev", "rev", "N", "Revision number")
                    .value_parser(clap::value_parser!(i64)),
            )
    };
    let decision = |name, about| {
        revision(name, about)
            .arg(req_arg(
                "comment",
                "comment",
                "TEXT",
                "Why you made this decision",
            ))
            .arg(confirm_arg())
    };
    Command::new("spec")
        .subcommand(revision("propose", "Ask for a decision on a draft"))
        .subcommand(decision("revise", "Request changes to a proposed revision"))
        .subcommand(decision("reject", "Reject a proposed revision"))
        .about("Manage specs")
        .subcommand_required(true)
        .subcommand(
            Command::new("create")
                .about("Create a spec (draft revision 1)")
                .arg(req_arg("title", "title", "TITLE", "Spec title"))
                .args(content_args())
                .group(group.clone()),
        )
        .subcommand(
            Command::new("draft-rev")
                .about("Draft a new revision from the latest")
                .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
                .args(content_args())
                .group(group),
        )
        .subcommand(
            Command::new("list")
                .about("List specs")
                .arg(opt_arg(
                    "status",
                    "status",
                    "STATUS",
                    "DRAFT, APPROVED or SUPERSEDED",
                ))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(
            Command::new("show")
                .about("Show a spec revision")
                .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
                .arg(
                    opt_arg("rev", "rev", "N", "Revision number")
                        .value_parser(clap::value_parser!(i64)),
                ),
        )
        .subcommand(
            Command::new("approve")
                .about("Approve a draft revision")
                .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
                .arg(
                    req_arg("rev", "rev", "N", "Revision number")
                        .value_parser(clap::value_parser!(i64)),
                )
                .arg(confirm_arg())
                .arg(opt_arg("note", "note", "TEXT", "Approval note")),
        )
}

pub fn req_command() -> Command {
    Command::new("req")
        .about("Manage requirements")
        .subcommand_required(true)
        .subcommand(
            Command::new("add")
                .about("Add a requirement to a draft revision")
                .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
                .arg(
                    req_arg("rev", "rev", "N", "Revision number")
                        .value_parser(clap::value_parser!(i64)),
                )
                .arg(req_arg("title", "title", "TITLE", "Requirement title"))
                .arg(req_arg("body", "body", "TEXT", "Requirement body")),
        )
        .subcommand(
            Command::new("remove")
                .about("Remove a requirement from a draft revision")
                .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
                .arg(
                    req_arg("rev", "rev", "N", "Revision number")
                        .value_parser(clap::value_parser!(i64)),
                )
                .arg(pos_arg("req_key", "REQ-XXX", "Requirement key"))
                .arg(confirm_arg()),
        )
        .subcommand(
            Command::new("list")
                .about("List requirements of a spec revision")
                .arg(pos_arg("spec_key", "SPEC-XXX", "Spec key"))
                .arg(
                    opt_arg("rev", "rev", "N", "Revision number")
                        .value_parser(clap::value_parser!(i64)),
                ),
        )
}

pub fn ac_command() -> Command {
    Command::new("ac")
        .about("Manage acceptance criteria")
        .subcommand_required(true)
        .subcommand(
            Command::new("add")
                .about("Append a criterion to a requirement")
                .arg(pos_arg("req_key", "REQ-XXX", "Requirement key"))
                .arg(
                    opt_arg("kind", "kind", "KIND", "PROOF or HUMAN")
                        .default_value("PROOF")
                        .value_parser(["PROOF", "HUMAN"]),
                )
                .arg(req_arg(
                    "description",
                    "description",
                    "TEXT",
                    "Criterion description",
                )),
        )
        .subcommand(
            Command::new("list")
                .about("List criteria of a spec revision")
                .arg(req_arg("spec", "spec", "SPEC-XXX", "Spec key"))
                .arg(
                    opt_arg("rev", "rev", "N", "Revision number")
                        .value_parser(clap::value_parser!(i64)),
                )
                .arg(opt_arg("req", "req", "REQ-XXX", "Only this requirement")),
        )
}

pub fn parse(name: &str, m: &ArgMatches) -> Result<Cmd, CliError> {
    let cmd = match (name, m.subcommand()) {
        ("project", Some(("create", s))) => Cmd::ProjectCreate {
            slug: get_req_str(s, "slug")?,
            name: get_req_str(s, "name")?,
            description: get_str(s, "description"),
        },
        ("project", Some(("list", s))) => Cmd::ProjectList {
            limit: limit_of(s),
            cursor: cursor_of(s),
        },
        ("project", Some(("show", s))) => Cmd::ProjectShow {
            slug: get_req_str(s, "slug")?,
        },
        ("project", Some(("archive", s))) => Cmd::ProjectArchive {
            slug: get_req_str(s, "slug")?,
            confirm: s.get_flag("confirm"),
        },
        ("spec", Some(("create", s))) => Cmd::SpecCreate {
            title: get_req_str(s, "title")?,
            content: get_str(s, "content"),
            content_file: get_str(s, "content-file"),
        },
        ("spec", Some(("draft-rev", s))) => Cmd::SpecDraftRev {
            spec: get_req_str(s, "spec_key")?,
            content: get_str(s, "content"),
            content_file: get_str(s, "content-file"),
        },
        ("spec", Some(("list", s))) => Cmd::SpecList {
            status: get_str(s, "status"),
            limit: limit_of(s),
            cursor: cursor_of(s),
        },
        ("spec", Some(("show", s))) => Cmd::SpecShow {
            spec: get_req_str(s, "spec_key")?,
            rev: rev_of(s),
        },
        ("spec", Some(("propose", s))) => Cmd::SpecPropose {
            spec: get_req_str(s, "spec_key")?,
            rev: req_rev(s)?,
        },
        ("spec", Some((name @ ("revise" | "reject"), s))) => Cmd::SpecDecide {
            spec: get_req_str(s, "spec_key")?,
            rev: req_rev(s)?,
            decision: if name == "revise" {
                "REQUEST_REVISION"
            } else {
                "REJECT"
            },
            comment: get_req_str(s, "comment")?,
            confirm: s.get_flag("confirm"),
        },
        ("spec", Some(("approve", s))) => Cmd::SpecApprove {
            spec: get_req_str(s, "spec_key")?,
            rev: req_rev(s)?,
            confirm: s.get_flag("confirm"),
            note: get_str(s, "note"),
        },
        ("req", Some(("add", s))) => Cmd::ReqAdd {
            spec: get_req_str(s, "spec_key")?,
            rev: req_rev(s)?,
            title: get_req_str(s, "title")?,
            body: get_req_str(s, "body")?,
        },
        ("req", Some(("remove", s))) => Cmd::ReqRemove {
            spec: get_req_str(s, "spec_key")?,
            rev: req_rev(s)?,
            req: get_req_str(s, "req_key")?,
            confirm: s.get_flag("confirm"),
        },
        ("req", Some(("list", s))) => Cmd::ReqList {
            spec: get_req_str(s, "spec_key")?,
            rev: rev_of(s),
        },
        ("ac", Some(("add", s))) => Cmd::AcAdd {
            req: get_req_str(s, "req_key")?,
            kind: get_req_str(s, "kind")?,
            description: get_req_str(s, "description")?,
        },
        ("ac", Some(("list", s))) => Cmd::AcList {
            spec: get_req_str(s, "spec")?,
            rev: rev_of(s),
            req: get_str(s, "req"),
        },
        _ => return Err(CliError::validation("invalid arguments")),
    };
    Ok(cmd)
}

pub(crate) fn read_file_bytes(path: &str) -> Result<Vec<u8>, CliError> {
    std::fs::read(path).map_err(|_| CliError::validation("cannot read file"))
}

pub(crate) fn read_file_text(path: &str) -> Result<String, CliError> {
    let bytes = read_file_bytes(path)?;
    String::from_utf8(bytes).map_err(|_| CliError::validation("file is not valid UTF-8"))
}

fn spec_content(
    content: &Option<String>,
    content_file: &Option<String>,
) -> Result<String, CliError> {
    match (content, content_file) {
        (Some(c), None) => Ok(c.clone()),
        (None, Some(p)) => read_file_text(p),
        _ => Err(CliError::validation("invalid arguments")),
    }
}

/// Full spec detail in either mode (proxy SpecGet / direct show_spec);
/// the `req list`/`ac list` verbs are local projections of it.
async fn spec_detail(
    g: &Globals,
    slug: &str,
    spec: &str,
    rev: Option<i64>,
) -> Result<Value, CliError> {
    match select_backend(g)? {
        Backend::Proxy(client) => {
            let mut query: Vec<(&'static str, String)> = Vec::new();
            if let Some(n) = rev {
                query.push(("rev", n.to_string()));
            }
            let args = client_args(
                g,
                false,
                &[("slug", slug.to_string()), ("spec_key", spec.to_string())],
                query,
                None,
            );
            let out = proxy_outcome(&client, Operation::SpecGet, args).await?;
            Ok(out.data)
        }
        Backend::Direct(_) => direct_call(g, |s| s.show_spec(slug, spec, rev)),
    }
}

pub async fn run(g: &Globals, cmd: &Cmd) -> Result<Outcome, CliError> {
    match cmd {
        Cmd::ProjectCreate {
            slug,
            name,
            description,
        } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let mut body = json!({"slug": slug, "name": name});
                if let Some(d) = description {
                    body["description"] = json!(d);
                }
                let args = client_args(g, true, &[], Vec::new(), Some(body));
                proxy_outcome(&client, Operation::ProjectCreate, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| {
                    s.create_project(audit(g), slug, name, description.as_deref())
                })?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::ProjectList { limit, cursor } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let mut query = Vec::new();
                query_limit(&mut query, limit);
                query_push(&mut query, "cursor", cursor);
                let args = client_args(g, false, &[], query, None);
                proxy_outcome(&client, Operation::ProjectList, args).await
            }
            Backend::Direct(_) => {
                let env = direct_call(g, |s| {
                    s.list_projects(None, limit.unwrap_or(50), cursor.as_deref())
                })?;
                outcome_from_list(env)
            }
        },
        Cmd::ProjectShow { slug } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(g, false, &[("slug", slug.clone())], Vec::new(), None);
                proxy_outcome(&client, Operation::ProjectGet, args).await
            }
            Backend::Direct(_) => {
                let data = direct_call(g, |s| s.show_project(slug))?;
                Ok(outcome_from_detail(data, Some(slug.clone())))
            }
        },
        Cmd::ProjectArchive { slug, confirm } => match select_backend(g)? {
            Backend::Proxy(client) => {
                let args = client_args(
                    g,
                    true,
                    &[("slug", slug.clone())],
                    Vec::new(),
                    Some(json!({"confirm": confirm})),
                );
                proxy_outcome(&client, Operation::ProjectArchive, args).await
            }
            Backend::Direct(_) => {
                let resp = direct_call(g, |s| s.archive_project(audit(g), slug, *confirm))?;
                Ok(outcome_from_response(&resp))
            }
        },
        Cmd::SpecCreate {
            title,
            content,
            content_file,
        } => {
            let slug = require_project(g)?;
            let content = spec_content(content, content_file)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug)],
                        Vec::new(),
                        Some(json!({"title": title, "content": content})),
                    );
                    proxy_outcome(&client, Operation::SpecCreate, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| s.create_spec(audit(g), &slug, title, &content))?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::SpecDraftRev {
            spec,
            content,
            content_file,
        } => {
            let slug = require_project(g)?;
            let content = spec_content(content, content_file)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("spec_key", spec.clone())],
                        Vec::new(),
                        Some(json!({"content": content})),
                    );
                    proxy_outcome(&client, Operation::SpecDraft, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| s.draft_spec(audit(g), &slug, spec, &content))?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::SpecList {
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
                    proxy_outcome(&client, Operation::SpecList, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_specs(&slug, status.as_deref(), *limit, cursor.as_deref())
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::SpecShow { spec, rev } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    if let Some(n) = rev {
                        q.push(("rev", n.to_string()));
                    }
                    let args = client_args(
                        g,
                        false,
                        &[("slug", slug.clone()), ("spec_key", spec.clone())],
                        q,
                        None,
                    );
                    proxy_outcome(&client, Operation::SpecGet, args).await
                }
                Backend::Direct(_) => {
                    let data = direct_call(g, |s| s.show_spec(&slug, spec, *rev))?;
                    Ok(outcome_from_detail(data, Some(slug)))
                }
            }
        }
        Cmd::SpecPropose { spec, rev } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[
                            ("slug", slug),
                            ("spec_key", spec.clone()),
                            ("rev", rev.to_string()),
                        ],
                        Vec::new(),
                        Some(json!({})),
                    );
                    proxy_outcome(&client, Operation::SpecPropose, args).await
                }
                Backend::Direct(_) => Ok(outcome_from_response(&direct_call(g, |s| {
                    s.propose_spec(audit(g), &slug, spec, *rev)
                })?)),
            }
        }
        Cmd::SpecDecide {
            spec,
            rev,
            decision,
            comment,
            confirm,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[
                            ("slug", slug),
                            ("spec_key", spec.clone()),
                            ("rev", rev.to_string()),
                        ],
                        Vec::new(),
                        Some(json!({"decision":decision,"comment":comment,"confirm":confirm})),
                    );
                    proxy_outcome(&client, Operation::SpecDecide, args).await
                }
                Backend::Direct(_) => Ok(outcome_from_response(&direct_call(g, |s| {
                    s.decide_spec(audit(g), &slug, spec, *rev, decision, comment, *confirm)
                })?)),
            }
        }
        Cmd::SpecApprove {
            spec,
            rev,
            confirm,
            note,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut body = json!({"confirm": confirm});
                    if let Some(n) = note {
                        body["note"] = json!(n);
                    }
                    let args = client_args(
                        g,
                        true,
                        &[
                            ("slug", slug.clone()),
                            ("spec_key", spec.clone()),
                            ("rev", rev.to_string()),
                        ],
                        Vec::new(),
                        Some(body),
                    );
                    proxy_outcome(&client, Operation::SpecApprove, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        s.approve_spec(audit(g), &slug, spec, *rev, *confirm, note.as_deref())
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::ReqAdd {
            spec,
            rev,
            title,
            body,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let b = json!({"title": title, "body": body});
                    let args = client_args(
                        g,
                        true,
                        &[
                            ("slug", slug.clone()),
                            ("spec_key", spec.clone()),
                            ("rev", rev.to_string()),
                        ],
                        Vec::new(),
                        Some(b),
                    );
                    proxy_outcome(&client, Operation::ReqUpsert, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        s.upsert_requirement(audit(g), &slug, spec, *rev, None, title, body)
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::ReqRemove {
            spec,
            rev,
            req,
            confirm,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[
                            ("slug", slug.clone()),
                            ("spec_key", spec.clone()),
                            ("rev", rev.to_string()),
                            ("req_key", req.clone()),
                        ],
                        Vec::new(),
                        Some(json!({"confirm": confirm})),
                    );
                    proxy_outcome(&client, Operation::ReqRemove, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        s.remove_requirement(audit(g), &slug, spec, *rev, req, *confirm)
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::ReqList { spec, rev } => {
            let slug = require_project(g)?;
            let detail = spec_detail(g, &slug, spec, *rev).await?;
            let data = json!({
                "spec_key": spec,
                "rev": detail.get("rev").cloned().unwrap_or(Value::Null),
                "reqs": detail.get("reqs").cloned().unwrap_or(json!([])),
            });
            Ok(outcome_from_detail(data, Some(slug)))
        }
        Cmd::AcAdd {
            req,
            kind,
            description,
        } => {
            let slug = require_project(g)?;
            let item = json!({"kind": kind, "description": description});
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone()), ("req_key", req.clone())],
                        Vec::new(),
                        Some(json!({"mode": "append", "criteria": [item]})),
                    );
                    proxy_outcome(&client, Operation::CriteriaSet, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        s.set_criteria(audit(g), &slug, req, "append", std::slice::from_ref(&item))
                    })?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::AcList { spec, rev, req } => {
            let slug = require_project(g)?;
            let detail = spec_detail(g, &slug, spec, *rev).await?;
            let reqs = detail
                .get("reqs")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut criteria: Vec<Value> = Vec::new();
            let mut found = req.is_none();
            for row in &reqs {
                if req.as_deref() == row.get("req_key").and_then(Value::as_str) {
                    found = true;
                }
                if req.is_some() && req.as_deref() != row.get("req_key").and_then(Value::as_str) {
                    continue;
                }
                if let Some(items) = row.get("criteria").and_then(Value::as_array) {
                    criteria.extend(items.iter().cloned());
                }
            }
            if !found {
                return Err(CliError {
                    code: "NOT_FOUND",
                    message: "not found".to_string(),
                    exit: 5,
                    details: None,
                });
            }
            let data = json!({
                "spec_key": spec,
                "rev": detail.get("rev").cloned().unwrap_or(Value::Null),
                "criteria": criteria,
            });
            Ok(outcome_from_detail(data, Some(slug)))
        }
    }
}

//! Intent verbs (the CLI contract sections 4.2-4.4): project, ref,
//! spec, req and ac. Every verb runs through the shared proxy client
//! or the direct store command with identical envelopes; files are
//! hashed locally in both modes and never uploaded.
use crate::args::{
    CliError, Globals, confirm_arg, cursor_arg, flag_arg, get_req_str, get_str, limit_arg, opt_arg,
    pos_arg, query_limit, query_push, req_arg,
};
use crate::backend::{
    Backend, Outcome, audit, client_args, direct_call, encode_segment, outcome_from_detail,
    outcome_from_list, outcome_from_response, proxy_outcome, require_project, select_backend,
    split_csv,
};
use clap::{Arg, ArgGroup, ArgMatches, Command};
use deliver_core::canonical::{Sha256Hex, sha256_hex};
use deliver_server::client::Operation;
use serde_json::{Value, json};
use std::path::Path;
use std::str::FromStr;

pub const MAX_TEXT_BYTES: usize = 262_144;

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
    Next {
        can: Vec<String>,
        wait: u64,
    },
    Beat {
        key: String,
        take: String,
        says: Option<String>,
    },
    Done {
        key: String,
        body: Value,
    },
    FlowSet {
        file: String,
    },
    FlowShow {
        version: Option<i64>,
    },
    RefAdd {
        title: String,
        version: String,
        uri: Option<String>,
        file: Option<String>,
        sha256: Option<String>,
        text: Option<String>,
        text_file: Option<String>,
        truncate: bool,
    },
    RefList {
        query: Option<String>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    RefShow {
        ref_key: String,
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
        refs: Option<String>,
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
        threshold: Option<f64>,
        borderline_min: Option<f64>,
        rule_json: Option<String>,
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

pub fn flow_command() -> Command {
    Command::new("flow")
        .about("Manage the steps of a project")
        .subcommand_required(true)
        .subcommand(
            Command::new("set")
                .about("Check the steps in a JSON file and save them as a new version")
                .arg(req_arg("file", "file", "PATH", "JSON file with the steps")),
        )
        .subcommand(
            Command::new("show")
                .about("Show the newest version of the steps")
                .arg(
                    opt_arg("version", "version", "N", "An older version")
                        .value_parser(clap::value_parser!(i64)),
                ),
        )
}

pub fn ref_command() -> Command {
    Command::new("ref")
        .about("Manage references")
        .subcommand_required(true)
        .subcommand(
            Command::new("add")
                .about("Register a reference (hashes --file locally)")
                .arg(req_arg("title", "title", "TITLE", "Reference title"))
                .arg(req_arg(
                    "version",
                    "version",
                    "VERSION",
                    "Reference version",
                ))
                .arg(opt_arg(
                    "uri",
                    "uri",
                    "URI",
                    "Reference URI (defaults to encoded file basename)",
                ))
                .arg(opt_arg("file", "file", "PATH", "Local file to hash"))
                .arg(opt_arg(
                    "sha256",
                    "sha256",
                    "HEX",
                    "Expected SHA-256 hex digest",
                ))
                .arg(opt_arg("text", "text", "STR", "Extracted text excerpt"))
                .arg(opt_arg(
                    "text-file",
                    "text-file",
                    "PATH",
                    "File holding the text excerpt",
                ))
                .arg(flag_arg(
                    "truncate",
                    "truncate",
                    "Truncate text excerpt to 256 KiB",
                )),
        )
        .subcommand(
            Command::new("list")
                .about("List or search references")
                .arg(opt_arg("query", "query", "FTS", "Full-text search query"))
                .arg(limit_arg())
                .arg(cursor_arg()),
        )
        .subcommand(Command::new("show").about("Show a reference").arg(pos_arg(
            "ref_key",
            "REF-XXX",
            "Reference key",
        )))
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
    Command::new("spec")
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
                .arg(req_arg("body", "body", "TEXT", "Requirement body"))
                .arg(opt_arg(
                    "refs",
                    "refs",
                    "REFS",
                    "Comma-separated reference keys",
                )),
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
                    req_arg("kind", "kind", "KIND", "SPEC, DETERMINISTIC, EVAL or HUMAN")
                        .value_parser(["SPEC", "DETERMINISTIC", "EVAL", "HUMAN"]),
                )
                .arg(req_arg(
                    "description",
                    "description",
                    "TEXT",
                    "Criterion description",
                ))
                .arg(
                    opt_arg("threshold", "threshold", "0..1", "EVAL pass threshold")
                        .value_parser(clap::value_parser!(f64)),
                )
                .arg(
                    opt_arg(
                        "borderline-min",
                        "borderline-min",
                        "0..1",
                        "EVAL borderline minimum",
                    )
                    .value_parser(clap::value_parser!(f64)),
                )
                .arg(opt_arg(
                    "rule-json",
                    "rule-json",
                    "JSON",
                    "Criterion rule JSON",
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
        ("next", None) => Cmd::Next {
            can: m
                .get_many::<String>("can")
                .into_iter()
                .flatten()
                .cloned()
                .collect(),
            wait: m.get_one::<u64>("wait").copied().unwrap_or(0),
        },
        ("beat", None) => Cmd::Beat {
            key: get_req_str(m, "task_key")?,
            take: get_req_str(m, "take")?,
            says: get_str(m, "says"),
        },
        ("done", None) => {
            let mut body = json!({"take":get_req_str(m,"take")?,"answer":get_req_str(m,"answer")?});
            if let Some(note) = get_str(m, "note") {
                body["note"] = json!(note);
            }
            if m.get_flag("no-flags") {
                body["flags"] = json!([]);
            } else if let Some(values) = m.get_many::<String>("flag") {
                let mut flags: Vec<Value> = vec![];
                for value in values {
                    let (name, because) = value.split_once('=').ok_or_else(|| {
                        CliError::from_store(&deliver_store::StoreError::InvalidFlags)
                    })?;
                    if let Some(entry) = flags.iter_mut().find(|f| f["name"] == name) {
                        entry["because"]
                            .as_array_mut()
                            .expect("created as array")
                            .push(json!(because));
                    } else {
                        flags.push(json!({"name":name,"because":[because]}));
                    }
                }
                body["flags"] = json!(flags);
            }
            if let Some(uri) = get_str(m, "artifact-uri") {
                body["artifact"] =
                    json!({"artifact_uri":uri,"artifact_hash":get_req_str(m,"artifact-hash")?});
                if let Some(file) = get_str(m, "text-file") {
                    body["artifact"]["artifact_text"] = json!(read_file_text(&file)?);
                }
            }
            Cmd::Done {
                key: get_req_str(m, "task_key")?,
                body,
            }
        }
        ("flow", Some(("set", s))) => Cmd::FlowSet {
            file: get_req_str(s, "file")?,
        },
        ("flow", Some(("show", s))) => Cmd::FlowShow {
            version: s.get_one::<i64>("version").copied(),
        },
        ("ref", Some(("add", s))) => Cmd::RefAdd {
            title: get_req_str(s, "title")?,
            version: get_req_str(s, "version")?,
            uri: get_str(s, "uri"),
            file: get_str(s, "file"),
            sha256: get_str(s, "sha256"),
            text: get_str(s, "text"),
            text_file: get_str(s, "text-file"),
            truncate: s.get_flag("truncate"),
        },
        ("ref", Some(("list", s))) => Cmd::RefList {
            query: get_str(s, "query"),
            limit: limit_of(s),
            cursor: cursor_of(s),
        },
        ("ref", Some(("show", s))) => Cmd::RefShow {
            ref_key: get_req_str(s, "ref_key")?,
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
            refs: get_str(s, "refs"),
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
            threshold: s.get_one::<f64>("threshold").copied(),
            borderline_min: s.get_one::<f64>("borderline-min").copied(),
            rule_json: get_str(s, "rule-json"),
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

fn truncate_text(text: String, truncate: bool) -> Result<String, CliError> {
    if text.len() <= MAX_TEXT_BYTES {
        return Ok(text);
    }
    if !truncate {
        return Err(CliError::validation("text exceeds 256 KiB limit"));
    }
    let mut end = MAX_TEXT_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(text[..end].to_string())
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

#[allow(clippy::too_many_arguments)]
async fn run_ref_add(
    g: &Globals,
    slug: &str,
    title: &str,
    version: &str,
    uri: &Option<String>,
    file: &Option<String>,
    sha256: &Option<String>,
    text: &Option<String>,
    text_file: &Option<String>,
    truncate: bool,
) -> Result<Outcome, CliError> {
    // Local hashing in both modes; file bytes never leave the client.
    let mut computed: Option<String> = None;
    let mut file_uri: Option<String> = None;
    if let Some(path) = file {
        let bytes = read_file_bytes(path)?;
        let digest = sha256_hex(&bytes).to_string();
        if let Some(given) = sha256
            && given != &digest
        {
            return Err(CliError::artifact_hash_mismatch());
        }
        let base = Path::new(path)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| CliError::validation("invalid file path"))?;
        file_uri = Some(encode_segment(base));
        computed = Some(digest);
    }
    let sha = match (computed, sha256) {
        (Some(d), _) => d,
        (None, Some(given)) => {
            Sha256Hex::from_str(given).map_err(|_| CliError::validation("invalid sha256"))?;
            given.clone()
        }
        (None, None) => {
            return Err(CliError::validation("ref add requires --file or --sha256"));
        }
    };
    let raw_text = match (text, text_file) {
        (Some(t), None) => Some(t.clone()),
        (None, Some(p)) => Some(read_file_text(p)?),
        (Some(_), Some(_)) => {
            return Err(CliError::validation("invalid arguments"));
        }
        (None, None) => None,
    };
    let excerpt = match raw_text {
        Some(t) => Some(truncate_text(t, truncate)?),
        None => None,
    };
    let final_uri = uri.clone().or(file_uri);
    match select_backend(g)? {
        Backend::Proxy(client) => {
            let mut body = json!({"title": title, "version": version, "sha256": sha});
            if let Some(u) = &final_uri {
                body["uri"] = json!(u);
            }
            if let Some(t) = &excerpt {
                body["text_excerpt"] = json!(t);
            }
            let args = client_args(
                g,
                true,
                &[("slug", slug.to_string())],
                Vec::new(),
                Some(body),
            );
            proxy_outcome(&client, Operation::RefUpsert, args).await
        }
        Backend::Direct(_) => {
            let resp = direct_call(g, |s| {
                s.add_ref(
                    audit(g),
                    slug,
                    title,
                    version,
                    final_uri.as_deref(),
                    &sha,
                    excerpt.as_deref(),
                )
            })?;
            Ok(outcome_from_response(&resp))
        }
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
        Cmd::Next { can, wait } => {
            use std::time::{Duration, Instant};
            let slug = require_project(g)?;
            let backend = select_backend(g)?;
            let deadline = Instant::now() + Duration::from_secs(wait * 60);
            let names: Vec<_> = can.iter().map(String::as_str).collect();
            loop {
                let out = match &backend {
                    Backend::Proxy(client) => {
                        proxy_outcome(
                            client,
                            Operation::StepNext,
                            client_args(
                                g,
                                true,
                                &[("slug", slug.clone())],
                                vec![],
                                Some(json!({"can":can})),
                            ),
                        )
                        .await?
                    }
                    Backend::Direct(_) => {
                        outcome_from_response(&direct_call(g, |s| s.next(audit(g), &slug, &names))?)
                    }
                };
                if !out.data["task_key"].is_null() || Instant::now() >= deadline {
                    return Ok(out);
                }
                tokio::time::sleep(
                    Duration::from_secs(2).min(deadline.saturating_duration_since(Instant::now())),
                )
                .await;
                if Instant::now() >= deadline {
                    return Ok(out);
                }
            }
        }
        Cmd::Beat { key, take, says } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    proxy_outcome(
                        &client,
                        Operation::StepBeat,
                        client_args(
                            g,
                            true,
                            &[("slug", slug), ("task_key", key.clone())],
                            vec![],
                            Some(json!({"take":take,"says":says})),
                        ),
                    )
                    .await
                }
                Backend::Direct(_) => Ok(outcome_from_response(&direct_call(g, |s| {
                    s.beat(audit(g), &slug, key, take, says.as_deref())
                })?)),
            }
        }
        Cmd::Done { key, body } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    proxy_outcome(
                        &client,
                        Operation::StepDone,
                        client_args(
                            g,
                            true,
                            &[("slug", slug), ("task_key", key.clone())],
                            vec![],
                            Some(body.clone()),
                        ),
                    )
                    .await
                }
                Backend::Direct(_) => Ok(outcome_from_response(&direct_call(g, |s| {
                    s.done(audit(g), &slug, key, body)
                })?)),
            }
        }
        Cmd::FlowSet { file } => {
            let slug = &require_project(g)?;
            // Two equal keys in the file are a mistake, not "the last one wins".
            let flow = deliver_core::canonical::parse_strict(&read_file_bytes(file)?)
                .map_err(|_| CliError::validation("the file is not valid JSON"))?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        true,
                        &[("slug", slug.clone())],
                        Vec::new(),
                        Some(json!({ "flow": flow })),
                    );
                    proxy_outcome(&client, Operation::FlowSet, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| s.set_flow(audit(g), slug, &flow))?;
                    Ok(outcome_from_response(&resp))
                }
            }
        }
        Cmd::FlowShow { version } => {
            let slug = &require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let query = version.iter().map(|v| ("version", v.to_string())).collect();
                    let args = client_args(g, false, &[("slug", slug.clone())], query, None);
                    proxy_outcome(&client, Operation::FlowGet, args).await
                }
                Backend::Direct(_) => {
                    let data = direct_call(g, |s| s.show_flow(slug, *version))?;
                    Ok(outcome_from_detail(data, Some(slug.clone())))
                }
            }
        }
        Cmd::RefAdd {
            title,
            version,
            uri,
            file,
            sha256,
            text,
            text_file,
            truncate,
        } => {
            let slug = require_project(g)?;
            run_ref_add(
                g, &slug, title, version, uri, file, sha256, text, text_file, *truncate,
            )
            .await
        }
        Cmd::RefList {
            query,
            limit,
            cursor,
        } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut q = Vec::new();
                    query_push(&mut q, "q", query);
                    query_limit(&mut q, limit);
                    query_push(&mut q, "cursor", cursor);
                    let args = client_args(g, false, &[("slug", slug)], q, None);
                    proxy_outcome(&client, Operation::RefList, args).await
                }
                Backend::Direct(_) => {
                    let env = direct_call(g, |s| {
                        s.list_refs(
                            &slug,
                            query.as_deref(),
                            limit.unwrap_or(50),
                            cursor.as_deref(),
                        )
                    })?;
                    outcome_from_list(env)
                }
            }
        }
        Cmd::RefShow { ref_key } => {
            let slug = require_project(g)?;
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let args = client_args(
                        g,
                        false,
                        &[("slug", slug.clone()), ("ref_key", ref_key.clone())],
                        Vec::new(),
                        None,
                    );
                    proxy_outcome(&client, Operation::RefGet, args).await
                }
                Backend::Direct(_) => {
                    let data = direct_call(g, |s| s.show_ref(&slug, ref_key))?;
                    Ok(outcome_from_detail(data, Some(slug)))
                }
            }
        }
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
            refs,
        } => {
            let slug = require_project(g)?;
            let ref_keys: Option<Vec<String>> = refs.as_ref().map(|r| split_csv(r));
            match select_backend(g)? {
                Backend::Proxy(client) => {
                    let mut b = json!({"title": title, "body": body});
                    if let Some(keys) = &ref_keys {
                        b["ref_keys"] = json!(keys);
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
                        Some(b),
                    );
                    proxy_outcome(&client, Operation::ReqUpsert, args).await
                }
                Backend::Direct(_) => {
                    let resp = direct_call(g, |s| {
                        let refs_ref: Option<Vec<&str>> = ref_keys
                            .as_ref()
                            .map(|keys| keys.iter().map(String::as_str).collect());
                        s.upsert_requirement(
                            audit(g),
                            &slug,
                            spec,
                            *rev,
                            None,
                            title,
                            body,
                            refs_ref.as_deref(),
                        )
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
            threshold,
            borderline_min,
            rule_json,
        } => {
            let slug = require_project(g)?;
            let mut item = json!({"kind": kind, "description": description});
            if let Some(t) = threshold {
                item["threshold"] = json!(t);
            }
            if let Some(t) = borderline_min {
                item["borderline_min"] = json!(t);
            }
            if let Some(r) = rule_json {
                let parsed: Value = serde_json::from_str(r)
                    .map_err(|_| CliError::validation("invalid rule JSON"))?;
                item["rule_json"] = parsed;
            }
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
                        s.set_criteria(audit(g), &slug, req, "append", &[item.clone()])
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

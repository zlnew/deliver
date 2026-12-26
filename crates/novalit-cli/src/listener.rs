//! Only this process knows the command. The server sees the session protocol.
use crate::args::{CliError, Globals, get_req_str, pos_arg, req_arg};
use crate::backend::{
    Backend, Outcome, client_args, open_store, proxy_outcome, require_project, select_backend,
    split_csv,
};
use clap::{Arg, ArgMatches, Command};
use novalit_core::listener::{Action, Failure};
use novalit_server::client::{Client, Operation};
use novalit_store::Store;
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::AsyncWriteExt,
    time::{sleep, timeout},
};

const RETRIES: [u64; 4] = [5, 30, 120, 600];
const TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub enum Cmd {
    Listen {
        name: String,
        events: Vec<String>,
        limit: u32,
        argv: Vec<String>,
    },
    List,
    Retry(String),
    Forget(String),
}

pub fn listen_command() -> Command {
    Command::new("listen")
        .about("Run a command for each chosen project event")
        .arg(req_arg(
            "name",
            "name",
            "NAME",
            "Listener name in this project",
        ))
        .arg(req_arg(
            "on",
            "on",
            "EVENTS",
            "Event names separated by commas",
        ))
        .arg(
            Arg::new("limit")
                .long("limit")
                .value_name("N")
                .default_value("30")
                .value_parser(clap::value_parser!(u32).range(1..))
                .help("Stop after this many events in one hour, until listener retry"),
        )
        .arg(
            Arg::new("command")
                .last(true)
                .required(true)
                .num_args(1..)
                .help("Command and arguments. Reads one JSON event from stdin"),
        )
}

pub fn manage_command() -> Command {
    let name = || pos_arg("name", "NAME", "Listener name");
    Command::new("listener")
        .about("Manage this project's listeners")
        .subcommand_required(true)
        .subcommand(Command::new("list").about("Show listeners and lost pulses"))
        .subcommand(
            Command::new("retry")
                .about("Resume and try lost pulses again")
                .arg(name()),
        )
        .subcommand(
            Command::new("forget")
                .about("Forget a listener that is not running, and its place")
                .arg(name()),
        )
}

pub fn parse(name: &str, m: &ArgMatches) -> Result<Cmd, CliError> {
    if name == "listen" {
        return Ok(Cmd::Listen {
            name: get_req_str(m, "name")?,
            events: split_csv(&get_req_str(m, "on")?),
            limit: m.get_one::<u32>("limit").copied().unwrap_or(30),
            argv: m
                .get_many::<String>("command")
                .ok_or_else(|| CliError::validation("Give a command after --."))?
                .cloned()
                .collect(),
        });
    }
    match m.subcommand() {
        Some(("list", _)) => Ok(Cmd::List),
        Some(("retry", s)) => Ok(Cmd::Retry(get_req_str(s, "name")?)),
        Some(("forget", s)) => Ok(Cmd::Forget(get_req_str(s, "name")?)),
        _ => Err(CliError::validation("missing listener command")),
    }
}

enum Endpoint {
    Local(Store),
    Remote(Client),
}
struct Session<'a> {
    g: &'a Globals,
    project: String,
    name: &'a str,
    endpoint: Endpoint,
    reconnect_delay: Duration,
    sending: tokio::sync::Mutex<()>,
}

impl Session<'_> {
    async fn send(&self, action: Action) -> Result<Value, CliError> {
        // Renew and the event loop share one retry sequence during an outage.
        let _sending = self.sending.lock().await;
        let running = !matches!(action, Action::Start { .. } | Action::Release { .. });
        let mut delay = self.reconnect_delay;
        let mut disconnected = false;
        let result = loop {
            match &self.endpoint {
                Endpoint::Local(s) => match s.listen(&self.project, self.name, &action) {
                    Err(novalit_store::StoreError::Busy) if running => {}
                    r => break r.map_err(|e| CliError::from_store(&e)),
                },
                Endpoint::Remote(c) => {
                    let args = client_args(
                        self.g,
                        false,
                        &[("slug", self.project.clone()), ("name", self.name.into())],
                        vec![],
                        Some(json!(action)),
                    );
                    match proxy_outcome(c, Operation::ListenerSession, args).await {
                        Err(e) if running && e.code == "DAEMON_UNREACHABLE" => {}
                        r => break r.map(|out| out.data),
                    }
                }
            };
            if !disconnected {
                crate::emit_stderr("Listener connection lost. Retrying.");
                disconnected = true;
            }
            sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(30));
        };
        if disconnected && result.is_ok() {
            crate::emit_stderr("Listener connection restored.");
        }
        result.map_err(|mut e| {
            match e.code {
                "CONFLICT" if running => {
                    e.message = "This listener was taken over or forgotten.".into()
                }
                "NOT_FOUND" => e.message = "The project no longer exists.".into(),
                "UNAUTHORIZED" => e.message = "The server refused access. Check your token.".into(),
                _ => {}
            }
            e
        })
    }

    // Keep the lease alive even while a child runs or waits for a retry.
    async fn renew(&self, lease: &str) -> Result<(), CliError> {
        loop {
            sleep(Duration::from_secs(4)).await;
            self.send(Action::Renew {
                lease: lease.into(),
            })
            .await?;
        }
    }

    async fn pump(
        &self,
        lease: &str,
        argv: &[String],
        limit: u32,
        retries: &[u64],
    ) -> Result<(), CliError> {
        let mut stopped = false;
        loop {
            let next = self
                .send(Action::Poll {
                    lease: lease.into(),
                })
                .await?;
            if next["stopped"] == true && !stopped {
                crate::emit_stderr(&format!(
                    "Stopped at the hourly limit ({limit}). Run novalit listener retry {} --project {} to resume.",
                    self.name, self.project
                ));
            }
            stopped = next["stopped"] == true;
            let event = &next["event"];
            if event.is_null() {
                sleep(Duration::from_secs(1)).await;
                continue;
            }
            let id = event["event_id"]
                .as_str()
                .ok_or_else(|| CliError::internal("invalid event"))?;
            let input = format!("{event}\n");
            let mut reason = invoke(argv, input.as_bytes(), TIMEOUT).await.err();
            for delay in retries {
                if reason.is_none() {
                    break;
                }
                self.send(Action::Trying {
                    lease: lease.into(),
                })
                .await?;
                sleep(Duration::from_secs(*delay)).await;
                // The machine may have slept through the retry and a takeover.
                self.send(Action::Renew {
                    lease: lease.into(),
                })
                .await?;
                reason = invoke(argv, input.as_bytes(), TIMEOUT).await.err();
            }
            self.send(Action::Finish {
                lease: lease.into(),
                event_id: id.into(),
                reason,
            })
            .await?;
        }
    }
}

async fn invoke(argv: &[String], input: &[u8], duration: Duration) -> Result<(), Failure> {
    let mut child = tokio::process::Command::new(&argv[0])
        .args(&argv[1..])
        .env_remove("NOVALIT_TOKEN")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Failure::Start)?;
    let mut stdin = child.stdin.take().ok_or(Failure::Input)?;
    let result = timeout(duration, async {
        let sent = stdin.write_all(input).await;
        drop(stdin);
        let status = child.wait().await.map_err(|_| Failure::Interrupted)?;
        match status.code() {
            Some(0) => sent.map_err(|_| Failure::Input),
            Some(code) => Err(Failure::Exit(code)),
            None => Err(Failure::Interrupted),
        }
    })
    .await;
    match result {
        Ok(r) => r,
        Err(_) => {
            let _ = child.kill().await;
            Err(Failure::Timeout)
        }
    }
}

pub async fn run(g: &Globals, cmd: &Cmd) -> Result<Outcome, CliError> {
    let project = require_project(g)?;
    let backend = select_backend(g)?;
    let (op, name) = match cmd {
        Cmd::Listen {
            name,
            events,
            limit,
            argv,
        } => {
            let endpoint = match backend {
                Backend::Direct(path) => Endpoint::Local(open_store(&path)?),
                Backend::Proxy(c) => Endpoint::Remote(c),
            };
            let session = Session {
                g,
                project,
                name,
                endpoint,
                reconnect_delay: Duration::from_secs(1),
                sending: Default::default(),
            };
            let started = session
                .send(Action::Start {
                    events: events.clone(),
                    limit: *limit,
                })
                .await
                .map_err(|mut e| {
                    if e.code == "CONFLICT" {
                        e.message = "This listener is already running in the project.".into();
                    } else if e.code == "VALIDATION_ERROR" {
                        e.message = "Check the listener name and event types.".into();
                    }
                    e
                })?;
            let lease = started["lease"]
                .as_str()
                .ok_or_else(|| CliError::internal("missing lease"))?;
            crate::emit_stderr(&format!("Listening as {name} in {}.", session.project));
            tokio::select! {
                result = session.pump(lease, argv, *limit, &RETRIES) => result?,
                result = session.renew(lease) => result?,
                _ = crate::wait_for_shutdown_signal() => {}
            }
            session
                .send(Action::Release {
                    lease: lease.into(),
                })
                .await?;
            return Ok(Outcome::silent());
        }
        Cmd::List => (Operation::ListenerList, None),
        Cmd::Retry(name) => (Operation::ListenerAgain, Some(name)),
        Cmd::Forget(name) => (Operation::ListenerForget, Some(name)),
    };
    let data = match backend {
        Backend::Direct(path) => {
            let store = open_store(&path)?;
            match cmd {
                Cmd::Retry(n) => store.again(&project, n),
                Cmd::Forget(n) => store.forget_listener(&project, n),
                _ => store.listeners(&project),
            }
            .map_err(|e| CliError::from_store(&e))?
        }
        Backend::Proxy(c) => {
            let mut path = vec![("slug", project.clone())];
            if let Some(n) = name {
                path.push(("name", n.clone()))
            }
            proxy_outcome(&c, op, client_args(g, false, &path, vec![], None))
                .await?
                .data
        }
    };
    let mut out = Outcome::new(data, Some(project), None);
    if let Some(rows) = out.data["listeners"].as_array() {
        let mut lines = vec![];
        for row in rows {
            let state = row["state"].as_str().unwrap_or_default();
            let why = if state == "STOPPED" {
                " (hourly limit)"
            } else {
                ""
            };
            lines.push(format!(
                "{}  {state}{why}  {} behind  {}",
                row["name"].as_str().unwrap_or_default(),
                row["behind"],
                row["events"]
            ));
            for lost in row["lost"].as_array().into_iter().flatten() {
                lines.push(format!(
                    "  Lost {} {}: {}",
                    lost["type"], lost["about"], lost["why"]
                ));
            }
        }
        out.human = Some(lines.join("\n"));
    }
    Ok(out)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn ac_112_timeout_and_exit() {
        assert_eq!(RETRIES, [5, 30, 120, 600]);
        assert_eq!(TIMEOUT.as_secs(), 60);
        assert_eq!(
            invoke(
                &["sleep".into(), "3".into()],
                b"{}",
                Duration::from_millis(30)
            )
            .await,
            Err(Failure::Timeout)
        );
        assert_eq!(
            invoke(&["sh".into(), "-c".into(), "exit 7".into()], b"{}", TIMEOUT).await,
            Err(Failure::Exit(7))
        );
    }

    #[tokio::test]
    async fn ac_112_127_retry_in_order_then_replay_with_current_command() {
        use novalit_core::types::ActorSource;
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("events.db");
        let args = crate::args::build_cli()
            .try_get_matches_from(["novalit", "--db", db.to_str().unwrap(), "listener", "list"])
            .unwrap();
        let (g, _) = crate::args::resolve(&args).unwrap();
        let store = Store::open(&db).unwrap();
        let audit = novalit_store::Audit {
            actor: "test",
            source: ActorSource::Cli,
            key: None,
        };
        store.create_project(audit, "one", "One", None).unwrap();
        let session = Session {
            g: &g,
            project: "one".into(),
            name: "phone",
            endpoint: Endpoint::Local(open_store(&db).unwrap()),
            reconnect_delay: Duration::ZERO,
            sending: Default::default(),
        };
        let result = session
            .send(Action::Start {
                events: vec!["spec.drafted".into()],
                limit: 30,
            })
            .await
            .unwrap();
        let lease = result["lease"].as_str().unwrap();
        store.create_spec(audit, "one", "First", "one").unwrap();
        store.create_spec(audit, "one", "Second", "two").unwrap();
        let calls = dir.path().join("calls");
        let args = vec![
            "sh".into(),
            "-c".into(),
            r#"cat >> "$1"; echo never-save-this; if [ "$(wc -l < "$1")" -le 5 ]; then exit 7; fi"#
                .into(),
            "sh".into(),
            calls.to_str().unwrap().into(),
        ];
        let check = async {
            let list = || store.listeners("one").unwrap()["listeners"][0].clone();
            while list()["behind"] != 0 {
                sleep(Duration::from_millis(10)).await;
            }
            assert_eq!(list()["lost"][0]["why"], "exit code 7");
            assert_eq!(list()["heard"]["about"], "SPEC-002");
            store.again("one", "phone").unwrap();
            // Asked for again it waits, and it is done when nothing waits any more.
            assert_eq!(list()["lost"], json!([]));
            while list()["behind"] != 0 {
                sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::select! {
            r = session.pump(lease, &args, 30, &[0; 4]) => panic!("unexpected end: {r:?}"),
            r = timeout(Duration::from_secs(8), check) => r.unwrap(),
        }
        let events: Vec<_> = std::fs::read_to_string(calls)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str::<Value>(s).unwrap()["entity_key"].clone())
            .collect();
        assert_eq!(
            events,
            [
                "SPEC-001", "SPEC-001", "SPEC-001", "SPEC-001", "SPEC-001", "SPEC-002", "SPEC-001"
            ]
        );
    }

    #[tokio::test]
    async fn ac_109_111_server_outage_retries_finish_without_repeating_command() {
        use axum::{Json, Router, http::StatusCode, response::IntoResponse};
        use novalit_server::client::ClientConfig;
        use std::sync::{Arc, Mutex};
        let dir = tempfile::tempdir().unwrap();
        let calls = dir.path().join("calls");
        let args = crate::args::build_cli()
            .try_get_matches_from(["novalit", "listener", "list"])
            .unwrap();
        let (g, _) = crate::args::resolve(&args).unwrap();
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Client::new(ClientConfig {
            base_url: format!("http://{}", socket.local_addr().unwrap()),
            ..Default::default()
        })
        .unwrap();
        let session = Session {
            g: &g,
            project: "one".into(),
            name: "phone",
            endpoint: Endpoint::Remote(client),
            reconnect_delay: Duration::ZERO,
            sending: Default::default(),
        };
        let history = Arc::new(Mutex::new(Vec::new()));
        let requests = history.clone();
        let app = Router::new().fallback(move |Json(body): Json<Value>| {
            let requests = requests.clone();
            async move {
                let refused = match body["lease"].as_str() {
                    Some("denied") => Some((StatusCode::UNAUTHORIZED, "UNAUTHORIZED")),
                    Some("gone") => Some((StatusCode::NOT_FOUND, "NOT_FOUND")),
                    _ => None,
                };
                if let Some((status, code)) = refused {
                    return (
                        status,
                        Json(json!({"ok":false,"error":{"code":code,"message":"error"}})),
                    )
                        .into_response();
                }
                let mut requests = requests.lock().unwrap();
                requests.push(body);
                let data = match requests.len() {
                    1 => json!({"event":{"event_id":"first"}}),
                    2 => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
                    3 => json!({}),
                    _ => return (
                        StatusCode::CONFLICT,
                        Json(json!({"ok":false,"error":{"code":"CONFLICT","message":"conflict"}})),
                    )
                        .into_response(),
                };
                Json(json!({"ok":true,"data":data,"meta":{"project":"one","next_cursor":null}}))
                    .into_response()
            }
        });
        // Drop the connection at startup, then during the running session.
        let server = tokio::spawn(async move {
            drop(socket.accept().await.unwrap());
            drop(socket.accept().await.unwrap());
            axum::serve(socket, app).await.unwrap()
        });
        let start = session.send(Action::Start {
            events: vec!["spec.drafted".into()],
            limit: 30,
        });
        let err = timeout(Duration::from_secs(2), start)
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(err.code, "DAEMON_UNREACHABLE");
        let argv = [
            "sh".into(),
            "-c".into(),
            r#"cat >> "$1""#.into(),
            "sh".into(),
            calls.to_str().unwrap().into(),
        ];
        let err = timeout(Duration::from_secs(3), session.pump("ours", &argv, 30, &[]))
            .await
            .unwrap()
            .unwrap_err();
        for (lease, code, message) in [
            ("denied", "UNAUTHORIZED", "refused access"),
            ("gone", "NOT_FOUND", "project no longer exists"),
        ] {
            let renew = session.send(Action::Renew {
                lease: lease.into(),
            });
            let failure = timeout(Duration::from_secs(2), renew)
                .await
                .unwrap()
                .unwrap_err();
            assert_eq!(failure.code, code);
            assert!(failure.message.contains(message));
        }
        server.abort();
        assert_eq!(err.code, "CONFLICT");
        assert!(err.message.contains("taken over"));
        let requests = history.lock().unwrap();
        assert_eq!(requests.len(), 4);
        assert_eq!(requests[1]["action"], "finish");
        assert_eq!(requests[1], requests[2]);
        assert_eq!(
            std::fs::read_to_string(calls).unwrap(),
            "{\"event_id\":\"first\"}\n"
        );
    }
}

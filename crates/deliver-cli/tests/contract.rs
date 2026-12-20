//! TASK-024 / REQ-DLV-015/AC-DLV-015, REQ-DLV-018/AC-DLV-018:
//! black-box process tests for the deliver CLI shell.
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const TOKEN: &str = "test-token-0000";
const WATCHDOG: Duration = Duration::from_secs(30);

fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_deliver"))
}

#[derive(Debug)]
struct Out {
    code: i32,
    stdout: String,
    stderr: String,
}

fn base_env() -> HashMap<String, String> {
    HashMap::new()
}

fn spawn(args: &[String], envs: &HashMap<String, String>) -> Child {
    Command::new(bin())
        .args(args)
        .env_clear()
        .envs(envs.iter())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn deliver")
}

fn drain(mut child: Child) -> (i32, String, String) {
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let t_out = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(p) = &mut out_pipe {
            let _ = p.read_to_string(&mut s);
        }
        s
    });
    let t_err = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(p) = &mut err_pipe {
            let _ = p.read_to_string(&mut s);
        }
        s
    });
    let deadline = Instant::now() + WATCHDOG;
    let status = loop {
        match child.try_wait().expect("try_wait") {
            Some(s) => break s,
            None => {
                assert!(Instant::now() < deadline, "watchdog: process hung");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    };
    let stdout = t_out.join().unwrap_or_default();
    let stderr = t_err.join().unwrap_or_default();
    (status.code().unwrap_or(-1), stdout, stderr)
}

fn run(args: &[&str], envs: &HashMap<String, String>) -> Out {
    let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let (code, stdout, stderr) = drain(spawn(&owned, envs));
    Out {
        code,
        stdout,
        stderr,
    }
}

fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    let mut m = base_env();
    for (k, v) in pairs {
        m.insert(k.to_string(), v.to_string());
    }
    m
}

fn parse_envelope(stdout: &str) -> Value {
    let trimmed = stdout.trim();
    assert_eq!(
        trimmed.matches('\n').count(),
        0,
        "stdout must be a single JSON line: {stdout:?}"
    );
    serde_json::from_str(trimmed).expect("stdout is one JSON envelope")
}

fn assert_no_token(out: &Out) {
    assert!(!out.stdout.contains("test-token-0000"), "token in stdout");
    assert!(!out.stderr.contains("test-token-0000"), "token in stderr");
}

fn closed_port() -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").expect("bind probe");
    let p = l.local_addr().expect("addr").port();
    drop(l);
    p
}

fn tree_files(dir: &Path) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                v.extend(tree_files(&p));
            } else {
                v.push(p);
            }
        }
    }
    v
}

fn http_get(authority: &str, path: &str, token: Option<&str>) -> (u16, String) {
    let mut s = TcpStream::connect(authority).expect("connect");
    s.set_read_timeout(Some(Duration::from_secs(10)))
        .expect("timeout");
    let mut req = format!("GET {path} HTTP/1.1\r\nHost: {authority}\r\nConnection: close\r\n");
    if let Some(t) = token {
        req.push_str(&format!("Authorization: Bearer {t}\r\n"));
    }
    req.push_str("\r\n");
    s.write_all(req.as_bytes()).expect("write");
    let mut resp = String::new();
    s.read_to_string(&mut resp).expect("read");
    let status: u16 = resp
        .split_whitespace()
        .nth(1)
        .and_then(|x| x.parse().ok())
        .expect("status line");
    (status, resp)
}

struct Served {
    child: Child,
    authority: String,
    stdout: std::sync::Arc<std::sync::Mutex<String>>,
    stderr_so_far: String,
}

fn start_serve(args: &[&str], envs: &HashMap<String, String>) -> (Served, mpsc::Receiver<String>) {
    let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let mut child = spawn(&owned, envs);
    let mut err_pipe = child.stderr.take().expect("stderr pipe");
    let (tx, rx) = mpsc::channel::<String>();
    let tx2 = tx.clone();
    std::thread::spawn(move || {
        let mut line = String::new();
        let mut buf = [0u8; 1];
        loop {
            match err_pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if buf[0] == b'\n' {
                        let _ = tx2.send(std::mem::take(&mut line));
                    } else {
                        line.push(buf[0] as char);
                    }
                }
            }
        }
        if !line.is_empty() {
            let _ = tx2.send(line);
        }
    });
    let mut out_pipe = child.stdout.take().expect("stdout pipe");
    let stdout = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let stdout2 = stdout.clone();
    std::thread::spawn(move || {
        let mut s = String::new();
        let _ = out_pipe.read_to_string(&mut s);
        if let Ok(mut g) = stdout2.lock() {
            *g = s;
        }
    });
    let first = rx
        .recv_timeout(Duration::from_secs(20))
        .expect("serve listening line on stderr");
    let authority = first
        .trim()
        .strip_prefix("listening on http://")
        .expect("listening line format")
        .to_string();
    (
        Served {
            child,
            authority,
            stdout,
            stderr_so_far: first,
        },
        rx,
    )
}

fn stop_serve(mut served: Served, sig: &str) {
    let pid = served.child.id().to_string();
    let st = Command::new("kill")
        .args([sig, &pid])
        .status()
        .expect("kill cmd");
    assert!(st.success(), "kill {sig} failed");
    let deadline = Instant::now() + WATCHDOG;
    let status = loop {
        match served.child.try_wait().expect("try_wait") {
            Some(s) => break s,
            None => {
                assert!(Instant::now() < deadline, "watchdog: serve hung");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    };
    assert!(
        status.success(),
        "serve must exit cleanly on {sig}, got {status:?}"
    );
    assert!(
        !served.stderr_so_far.contains(TOKEN),
        "token in serve stderr"
    );
    if let Ok(g) = served.stdout.lock() {
        assert!(!g.contains(TOKEN), "token in serve stdout");
    }
}

#[test]
fn ac_dlv_015_modes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("sub").join("deliver.db");
    let db_s = db.to_string_lossy().into_owned();
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).expect("home");

    // init (human): stdout reports path, stderr clean, DB created.
    let out = run(
        &["--db", &db_s, "init"],
        &env(&[("HOME", home.to_str().expect("utf8"))]),
    );
    assert_eq!(out.code, 0, "init: {out:?}");
    assert!(out.stdout.contains(&db_s), "init stdout path: {out:?}");
    assert!(out.stderr.is_empty(), "init stderr: {out:?}");
    assert!(db.is_file(), "db created");
    assert_no_token(&out);

    // repeat init: idempotent exit 0, no data loss (doctor still ok after).
    let out = run(&["--db", &db_s, "init"], &env(&[]));
    assert_eq!(out.code, 0, "repeat init: {out:?}");
    assert!(db.is_file());

    // doctor (human): diagnostics on stdout, stderr empty.
    let out = run(&["--db", &db_s, "doctor"], &env(&[]));
    assert_eq!(out.code, 0, "doctor: {out:?}");
    assert!(
        out.stdout.contains("schema_version"),
        "doctor human: {out:?}"
    );
    assert!(
        out.stdout.contains("quick_check: ok"),
        "doctor human: {out:?}"
    );
    assert!(out.stderr.is_empty(), "doctor stderr: {out:?}");

    // doctor --json: single envelope, meta project/null cursor.
    let out = run(&["--db", &db_s, "--json", "doctor"], &env(&[]));
    assert_eq!(out.code, 0, "doctor json: {out:?}");
    let env_json = parse_envelope(&out.stdout);
    assert_eq!(env_json["ok"], true);
    assert!(env_json["data"]["schema_version"].as_i64().is_some());
    assert_eq!(env_json["meta"]["project"], Value::Null);
    assert_eq!(env_json["meta"]["next_cursor"], Value::Null);
    assert!(out.stderr.is_empty(), "json stderr: {out:?}");
    let direct_schema = env_json["data"]["schema_version"].clone();

    // quiet human init: no stdout payload.
    let out = run(&["-q", "--db", &db_s, "init"], &env(&[]));
    assert_eq!(out.code, 0, "quiet init: {out:?}");
    assert!(out.stdout.is_empty(), "quiet init stdout: {out:?}");

    // JSON wins over quiet.
    let out = run(&["-q", "--json", "--db", &db_s, "doctor"], &env(&[]));
    assert_eq!(out.code, 0);
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["ok"], true, "json wins over quiet: {out:?}");

    // --json init envelope shape.
    let out = run(
        &["--json", "--db", &db_s, "init"],
        &env(&[("USER", "alice")]),
    );
    assert_eq!(out.code, 0, "init json: {out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["ok"], true);
    assert_eq!(v["data"]["db"], Value::String(db_s.clone()));
    assert_eq!(v["meta"]["project"], Value::Null);

    // init/serve reject --server (human: stdout empty, stderr code, exit 2).
    for args in [
        vec!["--server", "http://127.0.0.1:9", "--db", &db_s, "init"],
        vec!["--server", "http://127.0.0.1:9", "serve"],
    ] {
        let out = run(&args, &env(&[]));
        assert_eq!(out.code, 2, "reject --server {args:?}: {out:?}");
        assert!(out.stdout.is_empty(), "human error stdout: {out:?}");
        assert!(
            out.stderr.contains("VALIDATION_ERROR"),
            "stderr code: {out:?}"
        );
    }

    // --db + --server conflict: human and JSON forms.
    let out = run(
        &["--db", &db_s, "--server", "http://127.0.0.1:9", "doctor"],
        &env(&[]),
    );
    assert_eq!(out.code, 2, "conflict: {out:?}");
    assert!(out.stdout.is_empty());
    assert!(out.stderr.contains("VALIDATION_ERROR"), "{out:?}");
    let out = run(
        &[
            "--json",
            "--db",
            &db_s,
            "--server",
            "http://127.0.0.1:9",
            "doctor",
        ],
        &env(&[]),
    );
    assert_eq!(out.code, 2, "conflict json: {out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["ok"], false);
    assert_eq!(v["error"]["code"], "VALIDATION_ERROR");
    assert!(out.stderr.is_empty(), "json error stderr: {out:?}");

    // unknown subcommand: clean usage error exit 2 (human + json).
    let out = run(&["frobnicate"], &env(&[]));
    assert_eq!(out.code, 2, "unknown: {out:?}");
    assert!(out.stdout.is_empty(), "unknown stdout: {out:?}");
    let out = run(&["--json", "frobnicate"], &env(&[]));
    assert_eq!(out.code, 2, "unknown json: {out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["ok"], false);
    assert_eq!(v["error"]["code"], "VALIDATION_ERROR");

    // unreachable proxy: exit 7 DAEMON_UNREACHABLE, local DB untouched.
    let proxy_home = dir.path().join("proxy-home");
    std::fs::create_dir_all(&proxy_home).expect("proxy home");
    let dead = format!("http://127.0.0.1:{}", closed_port());
    let out = run(
        &["--json", "--server", &dead, "doctor"],
        &env(&[
            ("HOME", proxy_home.to_str().unwrap()),
            ("XDG_DATA_HOME", proxy_home.to_str().unwrap()),
        ]),
    );
    assert_eq!(out.code, 7, "unreachable: {out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["error"]["code"], "DAEMON_UNREACHABLE");
    assert!(
        tree_files(&proxy_home).is_empty(),
        "proxy mode must not create local DB: {:?}",
        tree_files(&proxy_home)
    );
    let out = run(&["--server", &dead, "doctor"], &env(&[]));
    assert_eq!(out.code, 7, "unreachable human: {out:?}");
    assert!(out.stdout.is_empty(), "human error stdout: {out:?}");
    assert!(out.stderr.contains("DAEMON_UNREACHABLE"), "{out:?}");

    // serve smoke: --no-ui, token auth, proxy doctor parity, SIGTERM clean.
    let serve_db = dir.path().join("serve.db");
    let serve_db_s = serve_db.to_string_lossy().into_owned();
    let (served, _rx) = start_serve(
        &[
            "--db",
            &serve_db_s,
            "--token",
            TOKEN,
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--no-ui",
        ],
        &env(&[]),
    );
    let authority = served.authority.clone();
    let (status, _) = http_get(&authority, "/api/v1/health", None);
    assert_eq!(status, 200, "health");
    let (status, _) = http_get(&authority, "/", None);
    assert_eq!(status, 404, "--no-ui / must 404");
    let (status, _) = http_get(&authority, "/api/v1/doctor", None);
    assert_eq!(status, 401, "doctor without token must be 401");

    // doctor through proxy equals direct doctor in meaning.
    let out = run(
        &[
            "--json",
            "--server",
            &format!("http://{authority}"),
            "--token",
            TOKEN,
            "doctor",
        ],
        &env(&[]),
    );
    assert_eq!(out.code, 0, "proxy doctor: {out:?}");
    assert_no_token(&out);
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["data"]["schema_version"], direct_schema);
    assert_eq!(v["data"]["quick_check"], "ok");
    assert_eq!(v["data"]["grant_chain_ok"], true);

    // wrong token via proxy: exit 3 UNAUTHORIZED, token never printed.
    let out = run(
        &[
            "--json",
            "--server",
            &format!("http://{authority}"),
            "--token",
            "wrong-token-9999",
            "doctor",
        ],
        &env(&[]),
    );
    assert_eq!(out.code, 3, "wrong token: {out:?}");
    assert!(!out.stdout.contains("wrong-token-9999"));
    assert!(!out.stderr.contains("wrong-token-9999"));

    stop_serve(served, "-TERM");
}

#[test]
fn ac_dlv_015_precedence() {
    let dir = tempfile::tempdir().expect("tempdir");
    let flag_db = dir.path().join("flag.db");
    let env_db = dir.path().join("env.db");
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).expect("home");

    // db: flag > env.
    let out = run(
        &["--json", "--db", flag_db.to_str().unwrap(), "init"],
        &env(&[
            ("DELIVER_DB", env_db.to_str().unwrap()),
            ("HOME", home.to_str().unwrap()),
        ]),
    );
    assert_eq!(out.code, 0, "{out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["data"]["db"], flag_db.to_str().unwrap());
    assert!(flag_db.is_file());
    assert!(!env_db.exists(), "env db must lose to flag");

    // db: env > XDG default.
    let out = run(
        &["--json", "init"],
        &env(&[
            ("DELIVER_DB", env_db.to_str().unwrap()),
            ("HOME", home.to_str().unwrap()),
        ]),
    );
    assert_eq!(out.code, 0, "{out:?}");
    assert!(env_db.is_file());
    assert!(
        !home.join(".local/share/deliver/deliver.db").exists(),
        "default must lose to env"
    );

    // db: XDG default under HOME.
    let out = run(&["init"], &env(&[("HOME", home.to_str().unwrap())]));
    assert_eq!(out.code, 0, "{out:?}");
    let default_db = home.join(".local/share/deliver/deliver.db");
    assert!(default_db.is_file(), "XDG default created: {out:?}");
    assert!(out.stdout.contains(default_db.to_str().unwrap()), "{out:?}");

    // db: XDG_DATA_HOME honored.
    let xdg = dir.path().join("xdg");
    let out = run(
        &["init"],
        &env(&[
            ("HOME", home.to_str().unwrap()),
            ("XDG_DATA_HOME", xdg.to_str().unwrap()),
        ]),
    );
    assert_eq!(out.code, 0, "{out:?}");
    assert!(xdg.join("deliver/deliver.db").is_file(), "{out:?}");

    // project: flag > env (observable in JSON meta).
    let out = run(
        &[
            "--json",
            "--project",
            "flagproj",
            "--db",
            flag_db.to_str().unwrap(),
            "doctor",
        ],
        &env(&[("DELIVER_PROJECT", "envproj")]),
    );
    assert_eq!(out.code, 0, "{out:?}");
    assert_eq!(parse_envelope(&out.stdout)["meta"]["project"], "flagproj");
    let out = run(
        &["--json", "--db", flag_db.to_str().unwrap(), "doctor"],
        &env(&[("DELIVER_PROJECT", "envproj")]),
    );
    assert_eq!(parse_envelope(&out.stdout)["meta"]["project"], "envproj");

    // json: env true enables; flag beats env false.
    let out = run(
        &["--db", flag_db.to_str().unwrap(), "doctor"],
        &env(&[("DELIVER_JSON", "true")]),
    );
    assert_eq!(out.code, 0, "{out:?}");
    assert_eq!(parse_envelope(&out.stdout)["ok"], true);
    let out = run(
        &["--json", "--db", flag_db.to_str().unwrap(), "doctor"],
        &env(&[("DELIVER_JSON", "false")]),
    );
    assert_eq!(parse_envelope(&out.stdout)["ok"], true);

    // actor: flag > env > USER > local (observable in init JSON data).
    type ActorCase<'a> = (Vec<&'a str>, Vec<(&'a str, &'a str)>, &'a str);
    let cases: Vec<ActorCase> = vec![
        (
            vec!["--json", "--actor", "flagactor"],
            vec![("DELIVER_ACTOR", "envactor"), ("USER", "userx")],
            "flagactor",
        ),
        (
            vec!["--json"],
            vec![("DELIVER_ACTOR", "envactor"), ("USER", "userx")],
            "envactor",
        ),
        (vec!["--json"], vec![("USER", "userx")], "userx"),
        (vec!["--json"], vec![], "local"),
    ];
    for (pre, extra, expect_actor) in cases {
        let mut args = pre.clone();
        args.push("--db");
        args.push(flag_db.to_str().unwrap());
        args.push("init");
        let out = run(&args, &env(&extra));
        assert_eq!(out.code, 0, "{out:?}");
        let v = parse_envelope(&out.stdout);
        assert_eq!(v["data"]["actor"], expect_actor, "{out:?}");
    }

    // server/token: flag > env, proven against a real served instance.
    let serve_db = dir.path().join("prec-serve.db");
    let (served, _rx) = start_serve(
        &[
            "--db",
            serve_db.to_str().unwrap(),
            "--token",
            TOKEN,
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--no-ui",
            "--no-webhooks",
        ],
        &env(&[]),
    );
    let authority = served.authority.clone();
    let good = format!("http://{authority}");
    let bad = format!("http://127.0.0.1:{}", closed_port());

    // env server (good) + env token (good): works.
    let out = run(
        &["--json", "doctor"],
        &env(&[("DELIVER_SERVER", &good), ("DELIVER_TOKEN", TOKEN)]),
    );
    assert_eq!(out.code, 0, "env server/token: {out:?}");

    // flag server (good) beats env server (bad).
    let out = run(
        &["--json", "--server", &good, "doctor"],
        &env(&[("DELIVER_SERVER", &bad), ("DELIVER_TOKEN", TOKEN)]),
    );
    assert_eq!(out.code, 0, "flag server wins: {out:?}");

    // flag server (bad) beats env server (good): unreachable exit 7.
    let out = run(
        &["--json", "--server", &bad, "doctor"],
        &env(&[("DELIVER_SERVER", &good), ("DELIVER_TOKEN", TOKEN)]),
    );
    assert_eq!(out.code, 7, "flag server wins (bad): {out:?}");

    // flag token (wrong) beats env token (good): 401 exit 3.
    let out = run(
        &[
            "--json",
            "--server",
            &good,
            "--token",
            "wrong-token-9999",
            "doctor",
        ],
        &env(&[("DELIVER_TOKEN", TOKEN)]),
    );
    assert_eq!(out.code, 3, "flag token wins: {out:?}");

    // flag token (good) beats env token (wrong): works.
    let out = run(
        &["--json", "--server", &good, "--token", TOKEN, "doctor"],
        &env(&[("DELIVER_TOKEN", "wrong-token-9999")]),
    );
    assert_eq!(out.code, 0, "flag token wins (good): {out:?}");
    assert_no_token(&out);

    stop_serve(served, "-TERM");
}

#[test]
fn ac_dlv_015_serve_edges() {
    let dir = tempfile::tempdir().expect("tempdir");

    // non-loopback bind without token refused (exit 2), no serving.
    let out = run(
        &["serve", "--bind", "0.0.0.0:0"],
        &env(&[("HOME", dir.path().to_str().unwrap())]),
    );
    assert_eq!(out.code, 2, "non-loopback no token: {out:?}");
    assert!(out.stdout.is_empty(), "{out:?}");
    assert!(out.stderr.contains("VALIDATION_ERROR"), "{out:?}");

    // empty token counts as no token for non-loopback.
    let out = run(
        &["serve", "--bind", "0.0.0.0:0", "--token", ""],
        &env(&[("HOME", dir.path().to_str().unwrap())]),
    );
    assert_eq!(out.code, 2, "empty token: {out:?}");

    // default UI enabled: / is 200; SIGINT clean exit.
    let db = dir.path().join("ui.db");
    let (served, _rx) = start_serve(
        &[
            "--db",
            db.to_str().unwrap(),
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--no-webhooks",
        ],
        &env(&[]),
    );
    let (status, body) = http_get(&served.authority, "/", None);
    assert_eq!(status, 200, "/ with UI: {status} {body}");
    stop_serve(served, "-INT");

    // --help / --version exit 0 on stdout.
    let out = run(&["--help"], &env(&[]));
    assert_eq!(out.code, 0, "help: {out:?}");
    assert!(out.stdout.contains("init"), "help lists init: {out:?}");
    let out = run(&["--version"], &env(&[]));
    assert_eq!(out.code, 0, "version: {out:?}");
    assert!(!out.stdout.is_empty());
}

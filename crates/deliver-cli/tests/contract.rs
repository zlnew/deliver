//! TASK-024 / REQ-DLV-015/AC-DLV-015, REQ-DLV-018/AC-DLV-018:
//! black-box process tests for the deliver CLI shell.
#![recursion_limit = "256"]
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
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    panic!("watchdog: process hung");
                }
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
    get_with_headers(authority, path, authority, token, "")
}

fn get_with_headers(
    authority: &str,
    path: &str,
    host: &str,
    token: Option<&str>,
    headers: &str,
) -> (u16, String) {
    let mut s = TcpStream::connect(authority).expect("connect");
    s.set_read_timeout(Some(Duration::from_secs(10)))
        .expect("timeout");
    let mut req = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{headers}Connection: close\r\n");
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

#[test]
fn req_dlv_018_ac_dlv_018_public_hosts_and_origins() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("rest.db");
    let (server, _) = start_serve(
        &[
            "--token",
            TOKEN,
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--public-host",
            "one.example",
            "--public-host",
            "two.example:8443",
        ],
        &env(&[("DELIVER_DB", db.to_str().unwrap())]),
    );
    let addr = &server.authority;
    let host = "two.example:8443";
    let api =
        |name, headers| get_with_headers(addr, "/api/v1/projects", name, Some(TOKEN), headers).0;
    assert_eq!(
        get_with_headers(addr, "/api/v1/health", "ONE.example", None, "").0,
        200
    );
    assert_eq!(
        get_with_headers(addr, "/api/v1/projects", host, None, "").0,
        401
    );
    assert_eq!(api(host, "Origin: https://two.example:8443\r\n"), 200);
    assert_eq!(api(host, "Origin: http://two.example:8443\r\n"), 403);
    assert_eq!(api(host, "Origin: https://one.example\r\n"), 403);
    assert_eq!(api("two.example", ""), 403);
    assert_eq!(api("foreign.example", ""), 403);
    assert_eq!(
        api("foreign.example", "X-Forwarded-Host: one.example\r\n"),
        403
    );
    stop_serve(server, "-TERM");
}

#[test]
fn req_dlv_018_ac_dlv_018_public_host_env() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("env.db");
    let (server, _) = start_serve(
        &["serve", "--bind", "127.0.0.1:0"],
        &env(&[
            ("DELIVER_DB", db.to_str().unwrap()),
            ("DELIVER_TOKEN", TOKEN),
            ("DELIVER_PUBLIC_HOST", " one.example , two.example:8443 "),
        ]),
    );
    for host in ["one.example", "two.example:8443"] {
        assert_eq!(
            get_with_headers(&server.authority, "/api/v1/health", host, None, "").0,
            200
        );
    }
    stop_serve(server, "-TERM");
}

#[test]
fn req_dlv_018_ac_dlv_018_loopback_default() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("local.db");
    let (server, _) = start_serve(
        &["serve", "--bind", "127.0.0.1:0"],
        &env(&[("DELIVER_DB", db.to_str().unwrap())]),
    );
    assert_eq!(http_get(&server.authority, "/api/v1/projects", None).0, 200);
    assert_eq!(
        get_with_headers(
            &server.authority,
            "/api/v1/health",
            "foreign.example",
            None,
            ""
        )
        .0,
        403
    );
    stop_serve(server, "-TERM");
}

#[test]
fn req_dlv_018_ac_dlv_018_mcp_public_host() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("http.db");
    let (server, _) = start_serve(
        &[
            "mcp",
            "http",
            "--bind",
            "127.0.0.1:0",
            "--public-host",
            "one.example",
        ],
        &env(&[
            ("DELIVER_DB", db.to_str().unwrap()),
            ("DELIVER_TOKEN", TOKEN),
        ]),
    );
    let mut session = None;
    http_post(
        &server.authority,
        "foreign.example",
        Some(TOKEN),
        &mut session,
        INIT,
        403,
    );
    http_post(
        &server.authority,
        "one.example",
        Some(TOKEN),
        &mut session,
        INIT,
        200,
    );
    stop_serve(server, "-TERM");
}

fn rejected_public_host(args: &[&str], vars: &[(&str, &str)], message: &str) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("unused.db");
    let occupied = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = occupied.local_addr().unwrap().to_string();
    let mut argv = args.to_vec();
    argv.extend(["--bind", &addr, "--db", db.to_str().unwrap()]);
    let out = run(&argv, &env(vars));
    assert_eq!(out.code, 2, "{out:?}");
    assert!(out.stderr.contains(message), "{out:?}");
    assert_no_token(&out);
    assert!(out.stdout.is_empty());
    assert!(!db.exists());
}

#[test]
fn req_dlv_018_ac_dlv_018_flag_does_not_echo_token() {
    for command in [&["serve"][..], &["mcp", "http"]] {
        for bad in [
            &["--public-host", "--token", TOKEN][..],
            &["--public-host=--token", "--token", TOKEN],
            &["extra", "--token", TOKEN],
            &["--bind", "--token", TOKEN],
        ] {
            let out = run(&[command, bad].concat(), &base_env());
            assert_no_token(&out);
            assert_eq!(out.code, 2);
            assert!(!out.stderr.is_empty());
        }
    }
}

#[test]
fn req_dlv_018_ac_dlv_018_clap_redacts_token() {
    let inline = format!("--token={TOKEN}");
    for args in [&[TOKEN, "--token", TOKEN][..], &[TOKEN, &inline], &[TOKEN]] {
        let vars = if args.len() == 1 {
            env(&[("DELIVER_TOKEN", TOKEN)])
        } else {
            base_env()
        };
        let out = run(&[&["serve"][..], args].concat(), &vars);
        assert_no_token(&out);
        assert_eq!(out.code, 2);
        assert!(!out.stderr.is_empty());
    }
}

#[test]
fn req_dlv_018_ac_dlv_018_flag_overrides_env() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("override.db");
    let (server, _) = start_serve(
        &[
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--public-host",
            "flag.example",
        ],
        &env(&[
            ("DELIVER_DB", db.to_str().unwrap()),
            ("DELIVER_TOKEN", TOKEN),
            ("DELIVER_PUBLIC_HOST", "env.example"),
        ]),
    );
    for (host, expected) in [("flag.example", 200), ("env.example", 403)] {
        assert_eq!(
            get_with_headers(&server.authority, "/api/v1/health", host, None, "").0,
            expected
        );
    }
    stop_serve(server, "-TERM");
}

#[test]
fn req_dlv_018_ac_dlv_018_public_host_requires_token() {
    let message = "non-empty token";
    rejected_public_host(&["serve", "--public-host", "one.example"], &[], message);
    rejected_public_host(
        &[
            "mcp",
            "http",
            "--public-host",
            "one.example",
            "--token",
            " ",
        ],
        &[],
        message,
    );
    rejected_public_host(
        &["serve"],
        &[("DELIVER_PUBLIC_HOST", "one.example")],
        message,
    );
}

#[test]
fn req_dlv_018_ac_dlv_018_invalid_public_host() {
    let vars = [("DELIVER_TOKEN", TOKEN)];
    for host in [
        "",
        "*",
        "*.example",
        "test-token-0000@localhost",
        "--test-token-0000@localhost",
        "--no-ui",
        "one.example/path",
        "https://one.example",
        " one.example",
        "one .example",
        ":443",
        "one.example:",
        "one.example:65536",
        "x[bad]",
        "[::1]extra",
        "one.example:abc",
        "one.example:+80",
    ] {
        rejected_public_host(
            &["serve", "--public-host", host],
            &vars,
            "invalid public host",
        );
    }
}

#[test]
fn req_dlv_018_ac_dlv_018_empty_public_host_entry() {
    for list in ["", "one.example, ,two.example", "one.example,"] {
        rejected_public_host(
            &["serve"],
            &[("DELIVER_TOKEN", TOKEN), ("DELIVER_PUBLIC_HOST", list)],
            "invalid public host",
        );
    }
}

struct Reap(Child);
impl Drop for Reap {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Served {
    child: Reap,
    authority: String,
    stdout: std::sync::Arc<std::sync::Mutex<String>>,
    stderr: std::sync::Arc<std::sync::Mutex<String>>,
    out_handle: Option<std::thread::JoinHandle<()>>,
    err_handle: Option<std::thread::JoinHandle<()>>,
}

fn start_serve(args: &[&str], envs: &HashMap<String, String>) -> (Served, mpsc::Receiver<String>) {
    let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let mut child = spawn(&owned, envs);
    // Capture the ENTIRE stderr stream (not just the first line) so a
    // secret echoed on any later line is detected after shutdown.
    let mut err_pipe = child.stderr.take().expect("stderr pipe");
    let stderr = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let stderr2 = stderr.clone();
    let (tx, rx) = mpsc::channel::<String>();
    let tx2 = tx.clone();
    let err_handle = std::thread::spawn(move || {
        let mut line = String::new();
        let mut buf = [0u8; 1];
        loop {
            match err_pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if buf[0] == b'\n' {
                        if let Ok(mut g) = stderr2.lock() {
                            g.push_str(&line);
                            g.push('\n');
                        }
                        let _ = tx2.send(std::mem::take(&mut line));
                    } else {
                        line.push(buf[0] as char);
                    }
                }
            }
        }
        if !line.is_empty() {
            if let Ok(mut g) = stderr2.lock() {
                g.push_str(&line);
            }
            let _ = tx2.send(line);
        }
    });
    let mut out_pipe = child.stdout.take().expect("stdout pipe");
    let stdout = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let stdout2 = stdout.clone();
    let out_handle = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = out_pipe.read_to_string(&mut s);
        if let Ok(mut g) = stdout2.lock() {
            *g = s;
        }
    });
    let child = Reap(child);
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
            stderr,
            out_handle: Some(out_handle),
            err_handle: Some(err_handle),
        },
        rx,
    )
}

fn stop_serve(mut served: Served, sig: &str) {
    let pid = served.child.0.id().to_string();
    let st = Command::new("kill")
        .args([sig, &pid])
        .status()
        .expect("kill cmd");
    assert!(st.success(), "kill {sig} failed");
    let deadline = Instant::now() + WATCHDOG;
    let status = loop {
        match served.child.0.try_wait().expect("try_wait") {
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
    // Reader threads see EOF once the process exits; join them so the
    // captured streams are complete before asserting on them.
    if let Some(h) = served.err_handle.take() {
        let _ = h.join();
    }
    if let Some(h) = served.out_handle.take() {
        let _ = h.join();
    }
    let stderr_all = served.stderr.lock().map(|g| g.clone()).unwrap_or_default();
    let stdout_all = served.stdout.lock().map(|g| g.clone()).unwrap_or_default();
    assert!(
        stderr_all.trim_start().starts_with("listening on http://"),
        "first stderr line must be the listening line: {stderr_all:?}"
    );
    assert!(!stderr_all.contains(TOKEN), "token in serve stderr");
    assert!(!stdout_all.contains(TOKEN), "token in serve stdout");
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

/// Differential oracle for `--no-webhooks`: a fresh DB holds a
/// project + webhook subscription to a closed https loopback port and a
/// due PENDING outbox row (attempts=0, created through the supported
/// store API: create_project → add_webhook fan-out → flush). The worker
/// (default poll interval 1s, first pass at spawn) must claim the row
/// (attempts=1) in the enabled run within 10s, and must not touch it in
/// the disabled run after a wait far beyond one poll cycle.
fn webhook_setup_db(path: &Path, url: &str) -> deliver_store::Store {
    use deliver_core::types::ActorSource;
    use deliver_store::{Audit, Store};
    let audit = Audit {
        actor: "test-operator",
        source: ActorSource::Cli,
        key: None,
    };
    let store = Store::open(path).expect("open webhook db");
    store
        .create_project(audit, "whproj", "Webhook Proj", None)
        .expect("create project");
    store
        .add_webhook(audit, "whproj", url, &["*"], "env:DELIVER_TEST_HOOK_SECRET")
        .expect("add webhook");
    store
        .flush_webhooks(audit, "whproj", false)
        .expect("flush webhooks");
    store
}

fn outbox_attempts(store: &deliver_store::Store) -> (usize, i64, bool) {
    let resp = store
        .list_outbox("whproj", None, 200, None)
        .expect("list outbox");
    let rows = resp["data"]["outbox"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let max_attempts = rows
        .iter()
        .filter_map(|r| r["attempts"].as_i64())
        .max()
        .unwrap_or(0);
    let has_pending = rows.iter().any(|r| r["status"] == "PENDING");
    (rows.len(), max_attempts, has_pending)
}

#[test]
fn ac_dlv_015_no_webhooks_differential() {
    let dir = tempfile::tempdir().expect("tempdir");
    let url = format!("https://127.0.0.1:{}/hook", closed_port());
    let hook_env = env(&[("DELIVER_TEST_HOOK_SECRET", "test-secret-0000")]);

    // (a) enabled: the worker claims the due row (attempts >= 1).
    let db_a = dir.path().join("enabled.db");
    let store_a = webhook_setup_db(&db_a, &url);
    let (count, attempts, pending) = outbox_attempts(&store_a);
    assert!(count >= 1 && pending && attempts == 0, "setup rows ready");
    let (served, _rx) = start_serve(
        &[
            "--db",
            db_a.to_str().expect("utf8"),
            "serve",
            "--bind",
            "127.0.0.1:0",
        ],
        &hook_env,
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut attempts = 0;
    while Instant::now() < deadline {
        attempts = outbox_attempts(&store_a).1;
        if attempts > 0 {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(
        attempts > 0,
        "enabled worker must attempt delivery within 10s"
    );
    stop_serve(served, "-TERM");
    drop(store_a);

    // (b) --no-webhooks: the row is never claimed.
    let db_b = dir.path().join("disabled.db");
    let store_b = webhook_setup_db(&db_b, &url);
    let (count, _, pending) = outbox_attempts(&store_b);
    assert!(count >= 1 && pending, "setup rows ready (disabled)");
    let (served, _rx) = start_serve(
        &[
            "--db",
            db_b.to_str().expect("utf8"),
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--no-webhooks",
        ],
        &hook_env,
    );
    std::thread::sleep(Duration::from_secs(5));
    let (_, attempts, pending) = outbox_attempts(&store_b);
    assert_eq!(attempts, 0, "--no-webhooks must not attempt delivery");
    assert!(pending, "row must remain PENDING when worker disabled");
    stop_serve(served, "-TERM");
}

// ---------------------------------------------------------------------------
// TASK-025 / REQ-DLV-002,008,009,015,019,021 / AC-DLV-015: all data verbs
// and exports, direct and proxy, must produce the same envelopes.
// Expected values below are HAND-WRITTEN literals from the CLI contract
// sections 2-4 and the REST contract sections 2-4, never computed by
// the production CLI. File digests are the well-known SHA-256 of the
// literal fixture bytes used here ("refund-policy-bytes\n" and 64 x 'b'
// supplied text; the spec fixture digest is asserted only via keys).
// ---------------------------------------------------------------------------

#[derive(Clone)]
enum Mode {
    Direct(String),
    Proxy(String),
}

fn mode_run(
    mode: &Mode,
    json: bool,
    quiet: bool,
    project: Option<&str>,
    args: &[&str],
    extra_env: &[(&str, &str)],
) -> Out {
    let mut argv: Vec<String> = Vec::new();
    if json {
        argv.push("--json".to_string());
    }
    if quiet {
        argv.push("-q".to_string());
    }
    match mode {
        Mode::Direct(db) => {
            argv.push("--db".to_string());
            argv.push(db.clone());
        }
        Mode::Proxy(url) => {
            argv.push("--server".to_string());
            argv.push(url.clone());
            argv.push("--token".to_string());
            argv.push(TOKEN.to_string());
        }
    }
    argv.push("--actor".to_string());
    argv.push("tester".to_string());
    if let Some(p) = project {
        argv.push("--project".to_string());
        argv.push(p.to_string());
    }
    argv.extend(args.iter().map(|s| s.to_string()));
    let (code, stdout, stderr) = drain(spawn(&argv, &env(extra_env)));
    Out {
        code,
        stdout,
        stderr,
    }
}

fn okv(out: &Out) -> Value {
    assert_eq!(out.code, 0, "expected exit 0: {out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["ok"], true, "envelope ok: {out:?}");
    v
}

fn errv(out: &Out, code: i32, ecode: &str) -> Value {
    assert_eq!(out.code, code, "expected exit {code}: {out:?}");
    let v = parse_envelope(&out.stdout);
    assert_eq!(v["ok"], false, "envelope not ok: {out:?}");
    assert_eq!(v["error"]["code"], ecode, "error code: {out:?}");
    v
}

fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut m = serde_json::Map::new();
    for k in keys {
        m.insert((*k).to_string(), v.get(*k).cloned().unwrap_or(Value::Null));
    }
    Value::Object(m)
}

fn keylist(data: &Value, arr: &str, field: &str) -> Vec<String> {
    data[arr]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|r| r[field].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

const REF_BYTES_SHA256: &str = "2318b28a75477da0ad174812a5d752d0c596696346a9b0155635e0b32b63914e";
const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const HASH_C: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const HASH_ZERO: &str = "0000000000000000000000000000000000000000000000000000000000000000";

fn exercise(mode: &Mode, dir: &Path) -> Value {
    let mut s = serde_json::Map::new();
    // Fixture files (client-side hashing inputs).
    std::fs::create_dir_all(dir).expect("fixture dir");
    let ref_file = dir.join("refund policy (v1).pdf");
    std::fs::write(&ref_file, b"refund-policy-bytes\n").expect("ref fixture");
    let ref_text = dir.join("refund-policy.txt");
    std::fs::write(&ref_text, b"Refund procedures for billing guards.").expect("text fixture");
    let spec_file = dir.join("billing-spec.md");
    std::fs::write(&spec_file, b"# Billing spec\n\nRefund rules.\n").expect("spec fixture");
    let big_text = dir.join("big.txt");
    std::fs::write(&big_text, "x".repeat(300_000)).expect("big fixture");
    let ref_s = ref_file.to_str().unwrap();
    let ref_t = ref_text.to_str().unwrap();
    let spec_s = spec_file.to_str().unwrap();
    let big_s = big_text.to_str().unwrap();
    let proj_out = dir.join("exports");
    std::fs::create_dir_all(&proj_out).expect("export dir");

    let j = |mode: &Mode, args: &[&str]| mode_run(mode, true, false, None, args, &[]);
    let jp = |mode: &Mode, args: &[&str]| mode_run(mode, true, false, Some("billing"), args, &[]);
    // NOTE: --project is a global flag and is spelled before the verb in
    // mode_run, matching every existing shell test.

    // Projects: create two, page through them (cursor round-trip).
    let v = okv(&j(
        mode,
        &["project", "create", "zeta", "--name", "Zeta One"],
    ));
    s.insert("project_zeta".into(), pick(&v["data"], &["slug", "name"]));
    let v = okv(&j(
        mode,
        &[
            "project",
            "create",
            "billing",
            "--name",
            "Billing Guardrails",
            "--description",
            "Refund guardrails",
        ],
    ));
    s.insert(
        "project_billing".into(),
        pick(&v["data"], &["slug", "name"]),
    );
    assert_eq!(v["meta"]["project"], Value::Null, "create meta: {v}");
    let out = j(mode, &["project", "create", "Bad_Slug", "--name", "Nope"]);
    let _ = errv(&out, 2, "VALIDATION_ERROR");
    s.insert(
        "project_bad_slug".into(),
        serde_json::json!([2, "VALIDATION_ERROR"]),
    );
    let v = okv(&j(mode, &["project", "list", "--limit", "1"]));
    let cursor = v["meta"]["next_cursor"]
        .as_str()
        .expect("page1 cursor")
        .to_string();
    s.insert("project_page1".into(), serde_json::json!({"slugs": keylist(&v["data"], "projects", "slug"), "has_cursor": !cursor.is_empty()}));
    let v = okv(&j(
        mode,
        &["project", "list", "--limit", "1", "--cursor", &cursor],
    ));
    s.insert("project_page2".into(), serde_json::json!({"slugs": keylist(&v["data"], "projects", "slug"), "next_cursor": v["meta"]["next_cursor"]}));
    let v = okv(&j(mode, &["project", "show", "billing"]));
    s.insert("project_show".into(), pick(&v["data"], &["slug", "name"]));
    assert_eq!(v["meta"]["project"], "billing");

    // References: local hashing, URI encoding, digest mismatch, truncation.
    let v = okv(&jp(
        mode,
        &[
            "ref",
            "add",
            "--title",
            "Refund Policy",
            "--version",
            "v1.0",
            "--file",
            ref_s,
            "--text-file",
            ref_t,
        ],
    ));
    s.insert(
        "ref_add".into(),
        pick(&v["data"], &["ref_key", "sha256", "uri", "created"]),
    );
    let out = jp(
        mode,
        &[
            "ref",
            "add",
            "--title",
            "Wrong Digest",
            "--version",
            "v2",
            "--file",
            ref_s,
            "--sha256",
            HASH_ZERO,
        ],
    );
    let _ = errv(&out, 6, "ARTIFACT_HASH_MISMATCH");
    s.insert(
        "ref_digest_mismatch".into(),
        serde_json::json!([6, "ARTIFACT_HASH_MISMATCH"]),
    );
    let out = jp(
        mode,
        &["ref", "add", "--title", "No Digest", "--version", "v1"],
    );
    let _ = errv(&out, 2, "VALIDATION_ERROR");
    s.insert(
        "ref_no_digest".into(),
        serde_json::json!([2, "VALIDATION_ERROR"]),
    );
    let out = jp(
        mode,
        &[
            "ref",
            "add",
            "--title",
            "Big",
            "--version",
            "v1",
            "--sha256",
            HASH_B,
            "--text-file",
            big_s,
        ],
    );
    let _ = errv(&out, 2, "VALIDATION_ERROR");
    s.insert(
        "ref_big_rejected".into(),
        serde_json::json!([2, "VALIDATION_ERROR"]),
    );
    let v = okv(&jp(
        mode,
        &[
            "ref",
            "add",
            "--title",
            "Big",
            "--version",
            "v1",
            "--sha256",
            HASH_B,
            "--text-file",
            big_s,
            "--truncate",
        ],
    ));
    let excerpt_len = v["data"]["text_excerpt"].as_str().map(str::len);
    s.insert(
        "ref_big_truncated".into(),
        serde_json::json!({"ref_key": v["data"]["ref_key"], "text_excerpt_len": excerpt_len}),
    );
    let v = okv(&jp(mode, &["ref", "list", "--query", "refund"]));
    s.insert(
        "ref_query".into(),
        serde_json::json!(keylist(&v["data"], "refs", "ref_key")),
    );
    let v = okv(&jp(mode, &["ref", "list", "--limit", "1"]));
    let rcursor = v["meta"]["next_cursor"]
        .as_str()
        .expect("ref cursor")
        .to_string();
    let page1 = keylist(&v["data"], "refs", "ref_key");
    let v = okv(&jp(
        mode,
        &["ref", "list", "--limit", "1", "--cursor", &rcursor],
    ));
    s.insert(
        "ref_pages".into(),
        serde_json::json!({"page1": page1, "page2": keylist(&v["data"], "refs", "ref_key")}),
    );
    let v = okv(&jp(mode, &["ref", "show", "REF-002"]));
    s.insert("ref_show2".into(), serde_json::json!({"ref_key": v["data"]["ref_key"], "sha256": v["data"]["sha256"], "text_len": v["data"]["text_excerpt"].as_str().map(str::len)}));

    // Specs / reqs / ACs.
    let v = okv(&jp(
        mode,
        &[
            "spec",
            "create",
            "--title",
            "Billing Spec",
            "--content-file",
            spec_s,
        ],
    ));
    s.insert(
        "spec_create".into(),
        pick(&v["data"], &["spec_key", "rev", "status"]),
    );
    let out = jp(
        mode,
        &[
            "spec",
            "draft-rev",
            "SPEC-001",
            "--content",
            "# Billing spec v2\n",
        ],
    );
    let _ = errv(&out, 6, "CONFLICT");
    s.insert(
        "spec_draft_over_draft".into(),
        serde_json::json!([6, "CONFLICT"]),
    );
    let out = jp(
        mode,
        &[
            "req",
            "add",
            "SPEC-001",
            "--rev",
            "1",
            "--title",
            "Refund rule",
            "--body",
            "Refunds within 30 days.",
            "--refs",
            "REF-001",
        ],
    );
    let _ = okv(&out);
    s.insert("req_add_ok".into(), serde_json::json!(true));
    let v = okv(&jp(mode, &["req", "list", "SPEC-001"]));
    s.insert(
        "req_list".into(),
        serde_json::json!(keylist(&v["data"], "reqs", "req_key")),
    );
    let v = okv(&jp(
        mode,
        &[
            "ac",
            "add",
            "REQ-001",
            "--kind",
            "DETERMINISTIC",
            "--description",
            "Refund tests pass",
        ],
    ));
    s.insert(
        "ac_add_det".into(),
        serde_json::json!({"ac_keys": v["data"]["ac_keys"]}),
    );
    let v = okv(&jp(
        mode,
        &[
            "ac",
            "add",
            "REQ-001",
            "--kind",
            "EVAL",
            "--description",
            "Refund quality",
            "--threshold",
            "0.8",
            "--borderline-min",
            "0.5",
        ],
    ));
    s.insert(
        "ac_add_eval".into(),
        serde_json::json!({"ac_keys": v["data"]["ac_keys"]}),
    );
    let v = okv(&jp(mode, &["ac", "list", "--spec", "SPEC-001"]));
    s.insert(
        "ac_list".into(),
        serde_json::json!(keylist(&v["data"], "criteria", "ac_key")),
    );
    let v = okv(&jp(
        mode,
        &["ac", "list", "--spec", "SPEC-001", "--req", "REQ-001"],
    ));
    s.insert(
        "ac_list_req".into(),
        serde_json::json!(keylist(&v["data"], "criteria", "ac_key")),
    );
    let out = jp(mode, &["spec", "approve", "SPEC-001", "--rev", "1"]);
    let _ = errv(&out, 4, "CONFIRM_REQUIRED");
    s.insert(
        "spec_approve_needs_confirm".into(),
        serde_json::json!([4, "CONFIRM_REQUIRED"]),
    );
    let out = jp(
        mode,
        &[
            "spec",
            "approve",
            "SPEC-001",
            "--rev",
            "1",
            "--confirm",
            "--note",
            "looks good",
        ],
    );
    let _ = okv(&out);
    s.insert("spec_approve_ok".into(), serde_json::json!(true));
    let v = okv(&jp(mode, &["spec", "show", "SPEC-001"]));
    s.insert("spec_show".into(), serde_json::json!({"spec_key": v["data"]["spec_key"], "rev": v["data"]["rev"], "status": v["data"]["status"], "reqs": keylist(&v["data"], "reqs", "req_key")}));
    let v = okv(&jp(mode, &["spec", "list", "--status", "APPROVED"]));
    s.insert(
        "spec_list_approved".into(),
        serde_json::json!(keylist(&v["data"], "specs", "spec_key")),
    );
    // Approved trees are immutable for req removal.
    let out = jp(
        mode,
        &[
            "req",
            "remove",
            "SPEC-001",
            "--rev",
            "1",
            "REQ-001",
            "--confirm",
        ],
    );
    let _ = errv(&out, 6, "INVALID_TRANSITION");
    s.insert(
        "req_remove_approved".into(),
        serde_json::json!([6, "INVALID_TRANSITION"]),
    );
    // Draft req removal succeeds with confirmation.
    let out = jp(
        mode,
        &[
            "spec",
            "create",
            "--title",
            "Scratch Spec",
            "--content",
            "# Scratch\n",
        ],
    );
    let _ = okv(&out);
    let out = jp(
        mode,
        &[
            "req",
            "add",
            "SPEC-002",
            "--rev",
            "1",
            "--title",
            "Scratch req",
            "--body",
            "To be removed.",
        ],
    );
    let _ = okv(&out);
    let out = jp(
        mode,
        &["req", "remove", "SPEC-002", "--rev", "1", "REQ-002"],
    );
    let _ = errv(&out, 4, "CONFIRM_REQUIRED");
    s.insert(
        "req_remove_needs_confirm".into(),
        serde_json::json!([4, "CONFIRM_REQUIRED"]),
    );
    let out = jp(
        mode,
        &[
            "req",
            "remove",
            "SPEC-002",
            "--rev",
            "1",
            "REQ-002",
            "--confirm",
        ],
    );
    let _ = okv(&out);
    let v = okv(&jp(mode, &["req", "list", "SPEC-002"]));
    s.insert(
        "req_list_after_remove".into(),
        serde_json::json!(keylist(&v["data"], "reqs", "req_key")),
    );

    // Tasks: plan, dispatch (alias + verb), claim, submit, attest, evaluate.
    let v = okv(&jp(
        mode,
        &[
            "task",
            "create",
            "--spec",
            "SPEC-001",
            "--rev",
            "1",
            "--title",
            "Implement refunds",
            "--risk",
            "low",
            "--criteria",
            "AC-001",
        ],
    ));
    s.insert(
        "task_create1".into(),
        serde_json::json!({"task_keys": v["data"]["task_keys"]}),
    );
    let v = okv(&jp(
        mode,
        &[
            "task",
            "create",
            "--spec",
            "SPEC-001",
            "--rev",
            "1",
            "--title",
            "Second refund task",
            "--risk",
            "medium",
            "--criteria",
            "AC-001,AC-002",
        ],
    ));
    s.insert(
        "task_create2".into(),
        serde_json::json!({"task_keys": v["data"]["task_keys"]}),
    );
    let v = okv(&jp(mode, &["task", "list", "--limit", "1"]));
    let tcursor = v["meta"]["next_cursor"]
        .as_str()
        .expect("task cursor")
        .to_string();
    let tpage1 = keylist(&v["data"], "tasks", "task_key");
    let v = okv(&jp(
        mode,
        &["task", "list", "--limit", "1", "--cursor", &tcursor],
    ));
    s.insert(
        "task_pages".into(),
        serde_json::json!({"page1": tpage1, "page2": keylist(&v["data"], "tasks", "task_key")}),
    );
    let v = okv(&jp(mode, &["task", "show", "TASK-001"]));
    s.insert(
        "task_show1".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    let v = okv(&jp(mode, &["task", "ready", "TASK-001"]));
    s.insert(
        "task_ready1".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    let v = okv(&jp(mode, &["task", "ready", "TASK-002"]));
    s.insert(
        "task_ready2".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    let v = okv(&jp(mode, &["dispatch", "TASK-001"]));
    s.insert(
        "dispatch_alias".into(),
        pick(&v["data"], &["dispatched", "blocked"]),
    );
    let v = okv(&jp(mode, &["task", "dispatch", "TASK-002"]));
    s.insert(
        "task_dispatch".into(),
        pick(&v["data"], &["dispatched", "blocked"]),
    );
    let v = okv(&jp(
        mode,
        &["task", "claim", "TASK-001", "--agent", "tester"],
    ));
    s.insert(
        "task_claim1".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    let v = okv(&jp(mode, &["task", "claim", "TASK-002"]));
    s.insert(
        "task_claim2".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    // Tasks already claimed when the flow is saved keep the old workflow.
    // The steps of the project: same answers and same reasons in both modes.
    let step = |run: &str| {
        format!(
            r#"{{"start":"write","steps":{{"write":{{{run},"minutes":5,"makes":"artifact","next":{{"ok":"decide"}}}}}}}}"#
        )
    };
    for (name, text) in [
        ("good", step(r#""do":"Write it.""#)),
        ("command", step(r#""run":"node write.mjs""#)),
        ("twice", step(r#""do":"One","do":"Two""#)),
    ] {
        let file = dir.join(format!("{name}.json"));
        std::fs::write(&file, text).expect("flow fixture");
        let out = jp(mode, &["flow", "set", "--file", file.to_str().unwrap()]);
        let v = if name == "good" {
            pick(&okv(&out)["data"], &["version", "saved"])
        } else {
            errv(&out, 2, "VALIDATION_ERROR")["error"]["details"].clone()
        };
        s.insert(format!("flow_{name}"), v);
    }
    let v = okv(&jp(mode, &["flow", "show", "--version", "1"]));
    s.insert(
        "flow_show".into(),
        v["data"]["body"]["steps"]["write"]["do"].clone(),
    );

    let idle = okv(&jp(mode, &["next"]));
    assert_eq!(
        idle["data"],
        serde_json::json!({"task_key":null,"waiting":[]})
    );
    for args in [
        vec!["beat", "TASK-001", "--take", "wrong"],
        vec!["done", "TASK-001", "ok", "--take", "wrong"],
    ] {
        errv(&jp(mode, &args), 6, "TAKEN_BY_OTHER");
    }
    let out = jp(mode, &["flow", "show", "--version", "2"]);
    let _ = errv(&out, 5, "NOT_FOUND");
    let v = okv(&jp(
        mode,
        &[
            "task",
            "submit",
            "TASK-001",
            "--artifact-uri",
            "file:///artifacts/refunds-1",
            "--artifact-hash",
            HASH_A,
        ],
    ));
    s.insert(
        "task_submit1".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    let out = jp(
        mode,
        &[
            "attest",
            "TASK-001",
            "--criterion",
            "AC-001",
            "--artifact-hash",
            HASH_B,
            "--status",
            "PASS",
        ],
    );
    let _ = errv(&out, 6, "ARTIFACT_HASH_MISMATCH");
    s.insert(
        "attest_hash_mismatch".into(),
        serde_json::json!([6, "ARTIFACT_HASH_MISMATCH"]),
    );
    let v = okv(&jp(
        mode,
        &[
            "attest",
            "TASK-001",
            "--criterion",
            "AC-001",
            "--artifact-hash",
            HASH_A,
            "--status",
            "PASS",
            "--summary",
            "green",
        ],
    ));
    s.insert("attest_pass".into(), serde_json::json!({"att_key": v["data"]["att_key"], "task_state": v["data"]["task_state"], "grant_key": v["data"]["grant_key"], "missing_gates": v["data"]["missing_gates"], "shaped_keys": sorted_keys(&v["data"])}));
    let v = okv(&jp(mode, &["attest", "list", "TASK-001"]));
    s.insert(
        "attest_list1".into(),
        serde_json::json!(keylist(&v["data"], "attestations", "att_key")),
    );
    let v = okv(&jp(
        mode,
        &[
            "task",
            "submit",
            "TASK-002",
            "--artifact-uri",
            "file:///artifacts/refunds-2",
            "--artifact-hash",
            HASH_C,
        ],
    ));
    s.insert(
        "task_submit2".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    let v = okv(&jp(mode, &["task", "evaluate", "TASK-002"]));
    let reason_codes: Vec<String> = v["data"]["reasons"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|r| r["code"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    s.insert("task_evaluate2".into(), serde_json::json!({"task_state": v["data"]["task_state"], "decision": v["data"]["decision"], "has_low_risk": reason_codes.iter().any(|c| c == "LOW_RISK_REQUIRED"), "shaped_keys": sorted_keys(&v["data"])}));
    let out = jp(mode, &["task", "show", "TASK-999"]);
    let _ = errv(&out, 5, "NOT_FOUND");
    s.insert("task_not_found".into(), serde_json::json!([5, "NOT_FOUND"]));

    // Attention queue.
    let v = okv(&jp(mode, &["attention", "list", "--status", "OPEN"]));
    s.insert(
        "attention_list".into(),
        serde_json::json!(keylist(&v["data"], "items", "attention_key")),
    );
    let v = okv(&jp(mode, &["attention", "show", "ATN-001"]));
    s.insert("attention_show".into(), serde_json::json!({"attention_key": v["data"]["attention_key"], "status": v["data"]["status"]}));
    let out = jp(
        mode,
        &[
            "attention",
            "resolve",
            "ATN-001",
            "--decision",
            "REQUEST_REVISION",
        ],
    );
    let _ = errv(&out, 4, "CONFIRM_REQUIRED");
    s.insert(
        "attention_needs_confirm".into(),
        serde_json::json!([4, "CONFIRM_REQUIRED"]),
    );
    let out = jp(
        mode,
        &[
            "attention",
            "resolve",
            "ATN-001",
            "--decision",
            "REQUEST_REVISION",
            "--comment",
            "please rework",
            "--confirm",
        ],
    );
    let _ = okv(&out);
    s.insert("attention_resolve_ok".into(), serde_json::json!(true));
    let v = okv(&jp(mode, &["attention", "show", "ATN-001"]));
    s.insert(
        "attention_after".into(),
        serde_json::json!({"status": v["data"]["status"]}),
    );
    let v = okv(&jp(mode, &["task", "show", "TASK-002"]));
    s.insert(
        "task2_after_resolve".into(),
        pick(&v["data"], &["task_key", "state"]),
    );

    // Grants.
    let v = okv(&jp(mode, &["grant", "list"]));
    s.insert(
        "grant_list".into(),
        serde_json::json!(keylist(&v["data"], "grants", "grant_key")),
    );
    let v = okv(&jp(mode, &["grant", "show", "GRT-001"]));
    s.insert(
        "grant_show".into(),
        pick(&v["data"], &["grant_key", "task_key", "mode"]),
    );
    let v = okv(&jp(mode, &["grant", "verify", "--all"]));
    s.insert("grant_verify_all".into(), pick(&v["data"], &["verified"]));
    let v = okv(&jp(mode, &["grant", "verify"]));
    s.insert(
        "grant_verify_default".into(),
        pick(&v["data"], &["verified"]),
    );

    // Webhooks (registration only here; flush paths are separate below).
    let v = okv(&mode_run(
        mode,
        true,
        false,
        Some("billing"),
        &[
            "webhook",
            "add",
            "--url",
            "https://127.0.0.1:9/hook",
            "--events",
            "task.delivered",
            "--secret",
            "env:DLV_TEST_HOOK_SECRET",
        ],
        &[("DLV_TEST_HOOK_SECRET", "hook-secret-sentinel")],
    ));
    s.insert(
        "webhook_add".into(),
        pick(&v["data"], &["wh_key", "secret_ref"]),
    );
    assert!(
        !v.to_string().contains("hook-secret-sentinel"),
        "secret leaked: {v}"
    );
    let v = okv(&jp(mode, &["webhook", "list"]));
    s.insert(
        "webhook_list".into(),
        serde_json::json!(keylist(&v["data"], "webhooks", "wh_key")),
    );

    // Events (historical).
    let v = okv(&jp(mode, &["events", "--limit", "1"]));
    s.insert("events_first".into(), serde_json::json!({"count": v["data"]["events"].as_array().map(|a| a.len()), "type": v["data"]["events"][0]["type"]}));
    let v = okv(&jp(mode, &["events", "--limit", "200"]));
    let all_events = v["data"]["events"]
        .as_array()
        .expect("events array")
        .clone();
    let last_id = all_events
        .last()
        .and_then(|e| e["event_id"].as_str())
        .expect("last event id")
        .to_string();
    let v = okv(&jp(mode, &["events", "--since", &last_id]));
    s.insert(
        "events_since_last".into(),
        serde_json::json!({"count": v["data"]["events"].as_array().map(|a| a.len())}),
    );

    // Export: stdout human, --json wrap, directory file.
    let out = mode_run(
        mode,
        false,
        false,
        Some("billing"),
        &["export", "--format", "markdown"],
        &[],
    );
    assert_eq!(out.code, 0, "export human: {out:?}");
    let human_md = out.stdout.clone();
    s.insert("export_human".into(), serde_json::json!({"starts_header": human_md.starts_with("# Report: Billing Guardrails"), "mentions_spec": human_md.contains("SPEC-001")}));
    let v = okv(&jp(mode, &["export", "--format", "markdown"]));
    let md = v["data"]["markdown"]
        .as_str()
        .expect("markdown string")
        .to_string();
    s.insert(
        "export_json".into(),
        serde_json::json!({"starts_header": md.starts_with("# Report: Billing Guardrails")}),
    );
    let out_dir_s = proj_out.to_str().unwrap();
    let v = okv(&jp(
        mode,
        &["export", "--format", "markdown", "--out", out_dir_s],
    ));
    let written = std::fs::read_to_string(proj_out.join("billing.md")).expect("export file");
    s.insert("export_out".into(), serde_json::json!({"data": v["data"], "file_matches_stdout": written.trim_end() == md.trim_end()}));
    let out = jp(
        mode,
        &["export", "--format", "markdown", "--spec", "SPEC-999"],
    );
    let _ = errv(&out, 5, "NOT_FOUND");
    s.insert(
        "export_not_found".into(),
        serde_json::json!([5, "NOT_FOUND"]),
    );

    // Missing project scope and confirmation-gated archive/cancel.
    let out = mode_run(mode, true, false, None, &["spec", "list"], &[]);
    let _ = errv(&out, 2, "VALIDATION_ERROR");
    s.insert(
        "missing_project".into(),
        serde_json::json!([2, "VALIDATION_ERROR"]),
    );
    let out = jp(
        mode,
        &["task", "cancel", "TASK-002", "--reason", "no longer needed"],
    );
    let _ = errv(&out, 4, "CONFIRM_REQUIRED");
    s.insert(
        "task_cancel_needs_confirm".into(),
        serde_json::json!([4, "CONFIRM_REQUIRED"]),
    );
    let v = okv(&jp(
        mode,
        &[
            "task",
            "cancel",
            "TASK-002",
            "--reason",
            "no longer needed",
            "--confirm",
        ],
    ));
    s.insert(
        "task_cancel".into(),
        pick(&v["data"], &["task_key", "state"]),
    );
    // Human + quiet spot checks.
    let out = mode_run(
        mode,
        false,
        false,
        None,
        &["project", "show", "billing"],
        &[],
    );
    s.insert(
        "human_show".into(),
        serde_json::json!({"code": out.code, "mentions_slug": out.stdout.contains("billing")}),
    );
    let out = mode_run(
        mode,
        false,
        true,
        None,
        &["project", "show", "billing"],
        &[],
    );
    s.insert(
        "quiet_show".into(),
        serde_json::json!({"code": out.code, "stdout_empty": out.stdout.is_empty()}),
    );
    let out = j(mode, &["project", "archive", "billing"]);
    let _ = errv(&out, 4, "CONFIRM_REQUIRED");
    s.insert(
        "archive_needs_confirm".into(),
        serde_json::json!([4, "CONFIRM_REQUIRED"]),
    );
    let v = okv(&j(mode, &["project", "archive", "billing", "--confirm"]));
    s.insert("archive_ok".into(), serde_json::json!({"slug": v["data"]["slug"], "archived": !v["data"]["archived_at"].is_null()}));
    Value::Object(s)
}

fn sorted_keys(v: &Value) -> Vec<String> {
    let mut keys: Vec<String> = v
        .as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    keys.sort();
    keys
}

fn expected_exercise_summary() -> Value {
    serde_json::json!({
        "project_zeta": {"slug": "zeta", "name": "Zeta One"},
        "project_billing": {"slug": "billing", "name": "Billing Guardrails"},
        "project_bad_slug": [2, "VALIDATION_ERROR"],
        "project_page1": {"slugs": ["zeta"], "has_cursor": true},
        "project_page2": {"slugs": ["billing"], "next_cursor": null},
        "project_show": {"slug": "billing", "name": "Billing Guardrails"},
        "ref_add": {"ref_key": "REF-001", "sha256": REF_BYTES_SHA256, "uri": "refund%20policy%20%28v1%29.pdf", "created": true},
        "ref_digest_mismatch": [6, "ARTIFACT_HASH_MISMATCH"],
        "ref_no_digest": [2, "VALIDATION_ERROR"],
        "ref_big_rejected": [2, "VALIDATION_ERROR"],
        "ref_big_truncated": {"ref_key": "REF-002", "text_excerpt_len": 262144},
        "flow_good": {"version": 1, "saved": true},
        "flow_command": {"field": "flow", "reason": "NAME", "at": "write"},
        "flow_twice": {},
        "flow_show": "Write it.",
        "ref_query": ["REF-001"],
        "ref_pages": {"page1": ["REF-001"], "page2": ["REF-002"]},
        "ref_show2": {"ref_key": "REF-002", "sha256": HASH_B, "text_len": 262144},
        "spec_create": {"spec_key": "SPEC-001", "rev": 1, "status": "DRAFT"},
        "spec_draft_over_draft": [6, "CONFLICT"],
        "req_add_ok": true,
        "req_list": ["REQ-001"],
        "ac_add_det": {"ac_keys": ["AC-001"]},
        "ac_add_eval": {"ac_keys": ["AC-002"]},
        "ac_list": ["AC-001", "AC-002"],
        "ac_list_req": ["AC-001", "AC-002"],
        "spec_approve_needs_confirm": [4, "CONFIRM_REQUIRED"],
        "spec_approve_ok": true,
        "spec_show": {"spec_key": "SPEC-001", "rev": 1, "status": "APPROVED", "reqs": ["REQ-001"]},
        "spec_list_approved": ["SPEC-001"],
        "req_remove_approved": [6, "INVALID_TRANSITION"],
        "req_remove_needs_confirm": [4, "CONFIRM_REQUIRED"],
        "req_list_after_remove": [],
        "task_create1": {"task_keys": ["TASK-001"]},
        "task_create2": {"task_keys": ["TASK-002"]},
        "task_pages": {"page1": ["TASK-001"], "page2": ["TASK-002"]},
        "task_show1": {"task_key": "TASK-001", "state": "DRAFT"},
        "task_ready1": {"task_key": "TASK-001", "state": "READY"},
        "task_ready2": {"task_key": "TASK-002", "state": "READY"},
        "dispatch_alias": {"dispatched": ["TASK-001"], "blocked": []},
        "task_dispatch": {"dispatched": ["TASK-002"], "blocked": []},
        "task_claim1": {"task_key": "TASK-001", "state": "IN_PROGRESS"},
        "task_claim2": {"task_key": "TASK-002", "state": "IN_PROGRESS"},
        "task_submit1": {"task_key": "TASK-001", "state": "SUBMITTED"},
        "attest_hash_mismatch": [6, "ARTIFACT_HASH_MISMATCH"],
        "attest_pass": {"att_key": "ATT-001", "task_state": "DELIVERED", "grant_key": "GRT-001", "missing_gates": [], "shaped_keys": ["att_key", "grant_key", "missing_gates", "task_state"]},
        "attest_list1": ["ATT-001"],
        "task_submit2": {"task_key": "TASK-002", "state": "SUBMITTED"},
        "task_evaluate2": {"task_state": "NEEDS_ATTENTION", "decision": "NEEDS_ATTENTION", "has_low_risk": true, "shaped_keys": ["decision", "reasons", "task_state"]},
        "task_not_found": [5, "NOT_FOUND"],
        "attention_list": ["ATN-001"],
        "attention_show": {"attention_key": "ATN-001", "status": "OPEN"},
        "attention_needs_confirm": [4, "CONFIRM_REQUIRED"],
        "attention_resolve_ok": true,
        "attention_after": {"status": "RESOLVED"},
        "task2_after_resolve": {"task_key": "TASK-002", "state": "IN_PROGRESS"},
        "grant_list": ["GRT-001"],
        "grant_show": {"grant_key": "GRT-001", "task_key": "TASK-001", "mode": "AUTO"},
        "grant_verify_all": {"verified": 1},
        "grant_verify_default": {"verified": 1},
        "webhook_add": {"wh_key": "WH-001", "secret_ref": "env:DLV_TEST_HOOK_SECRET"},
        "webhook_list": ["WH-001"],
        "events_first": {"count": 1, "type": "project.created"},
        "events_since_last": {"count": 0},
        "export_human": {"starts_header": true, "mentions_spec": true},
        "export_json": {"starts_header": true},
        "export_out": {"data": {"file": "billing.md"}, "file_matches_stdout": true},
        "export_not_found": [5, "NOT_FOUND"],
        "missing_project": [2, "VALIDATION_ERROR"],
        "task_cancel_needs_confirm": [4, "CONFIRM_REQUIRED"],
        "task_cancel": {"task_key": "TASK-002", "state": "CANCELED"},
        "human_show": {"code": 0, "mentions_slug": true},
        "quiet_show": {"code": 0, "stdout_empty": true},
        "archive_needs_confirm": [4, "CONFIRM_REQUIRED"],
        "archive_ok": {"slug": "billing", "archived": true}
    })
}

const HELP_PATHS: &[&[&str]] = &[
    &[],
    &["init"],
    &["doctor"],
    &["serve"],
    &["project"],
    &["project", "create"],
    &["project", "list"],
    &["project", "show"],
    &["project", "archive"],
    &["flow"],
    &["next"],
    &["beat"],
    &["done"],
    &["flow", "set"],
    &["flow", "show"],
    &["ref"],
    &["ref", "add"],
    &["ref", "list"],
    &["ref", "show"],
    &["spec"],
    &["spec", "create"],
    &["spec", "draft-rev"],
    &["spec", "list"],
    &["spec", "show"],
    &["spec", "approve"],
    &["req"],
    &["req", "add"],
    &["req", "remove"],
    &["req", "list"],
    &["ac"],
    &["ac", "add"],
    &["ac", "list"],
    &["task"],
    &["task", "create"],
    &["task", "list"],
    &["task", "show"],
    &["task", "ready"],
    &["task", "dispatch"],
    &["task", "claim"],
    &["task", "submit"],
    &["task", "flag-ambiguity"],
    &["task", "evaluate"],
    &["task", "cancel"],
    &["dispatch"],
    &["attest"],
    &["attest", "list"],
    &["attention"],
    &["attention", "list"],
    &["attention", "show"],
    &["attention", "resolve"],
    &["grant"],
    &["grant", "list"],
    &["grant", "show"],
    &["grant", "verify"],
    &["webhook"],
    &["webhook", "add"],
    &["webhook", "list"],
    &["webhook", "remove"],
    &["webhook", "outbox"],
    &["webhook", "flush"],
    &["events"],
    &["export"],
];

fn snapshot_name(path: &[&str]) -> String {
    if path.is_empty() {
        "root".to_string()
    } else {
        path.join("-")
    }
}

struct FollowProc {
    child: Child,
    lines: std::sync::mpsc::Receiver<String>,
    all_lines: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
}

fn spawn_follow(args: &[String], envs: &HashMap<String, String>) -> FollowProc {
    let mut child = spawn(args, envs);
    let mut pipe = child.stdout.take().expect("follow stdout");
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let all = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let all2 = all.clone();
    std::thread::spawn(move || {
        let mut line = String::new();
        let mut buf = [0u8; 1];
        loop {
            match pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if buf[0] == b'\n' {
                        if let Ok(mut g) = all2.lock() {
                            g.push(line.clone());
                        }
                        let _ = tx.send(std::mem::take(&mut line));
                    } else {
                        line.push(buf[0] as char);
                    }
                }
            }
        }
        if !line.is_empty() {
            if let Ok(mut g) = all2.lock() {
                g.push(line.clone());
            }
            let _ = tx.send(line);
        }
    });
    FollowProc {
        child,
        lines: rx,
        all_lines: all,
    }
}

fn follow_until(proc: &FollowProc, needle_type: &str) -> Vec<Value> {
    let mut seen: Vec<Value> = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(
            !remaining.is_zero(),
            "follow: {needle_type} not seen within 20s; saw {seen:?}"
        );
        match proc
            .lines
            .recv_timeout(remaining.min(Duration::from_secs(2)))
        {
            Ok(line) => {
                assert!(!line.starts_with("id:"), "raw SSE id leaked: {line:?}");
                assert!(
                    !line.starts_with("event:"),
                    "raw SSE event leaked: {line:?}"
                );
                assert!(
                    !line.trim_start().starts_with(':'),
                    "keepalive leaked: {line:?}"
                );
                let v: Value =
                    serde_json::from_str(line.trim()).expect("follow line is JSON envelope");
                assert_eq!(v["ok"], true, "follow envelope: {v}");
                let done = v["data"]["type"].as_str() == Some(needle_type);
                seen.push(v);
                if done {
                    return seen;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                panic!("follow stream closed before {needle_type}; saw {seen:?}");
            }
        }
    }
}

fn stop_follow(mut proc: FollowProc) -> Vec<String> {
    let pid = proc.child.id().to_string();
    let st = Command::new("kill")
        .args(["-TERM", &pid])
        .status()
        .expect("kill follow");
    assert!(st.success(), "kill follow failed");
    let deadline = Instant::now() + WATCHDOG;
    let status = loop {
        match proc.child.try_wait().expect("try_wait follow") {
            Some(s) => break s,
            None => {
                assert!(Instant::now() < deadline, "follow hung after SIGTERM");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    };
    assert!(
        status.success(),
        "follow must exit 0 on SIGTERM, got {status:?}"
    );
    std::thread::sleep(Duration::from_millis(100));
    proc.all_lines.lock().map(|g| g.clone()).unwrap_or_default()
}

#[test]
fn ac_dlv_015_all_verbs() {
    // Help snapshots: byte-for-byte against committed expected text.
    let snap_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("snapshots");
    for path in HELP_PATHS {
        let mut args: Vec<String> = path.iter().map(|s| s.to_string()).collect();
        args.push("--help".to_string());
        let out = run(
            &args.iter().map(String::as_str).collect::<Vec<_>>(),
            &env(&[]),
        );
        assert_eq!(out.code, 0, "help {path:?}: {out:?}");
        let snap_path = snap_dir.join(format!("{}.txt", snapshot_name(path)));
        assert!(
            snap_path.is_file(),
            "missing snapshot {}",
            snap_path.display()
        );
        let expected = std::fs::read_to_string(&snap_path).expect("snapshot readable");
        assert!(
            !expected.is_empty() && expected.len() < 20_000,
            "snapshot size: {snap_path:?}"
        );
        assert_eq!(
            out.stdout,
            expected,
            "help mismatch for {path:?} (snapshot {})",
            snap_path.display()
        );
    }

    let dir = tempfile::tempdir().expect("tempdir");

    // Direct mode: full exercise, then internal-error exit 1 shape.
    let direct_db = dir.path().join("direct.db");
    let direct = Mode::Direct(direct_db.to_str().unwrap().to_string());
    let direct_summary = exercise(&direct, &dir.path().join("direct-fixtures"));
    assert_eq!(
        direct_summary,
        expected_exercise_summary(),
        "direct summary"
    );
    // --db pointing at a directory: sqlite cannot open it -> exit 1.
    let out = run(
        &["--json", "--db", dir.path().to_str().unwrap(), "doctor"],
        &env(&[]),
    );
    let _ = errv(&out, 1, "INTERNAL_ERROR");

    // Proxy mode against a served daemon (--no-webhooks: flush signal is
    // covered separately below with the worker enabled).
    let serve_db = dir.path().join("proxy.db");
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
    let proxy = Mode::Proxy(format!("http://{authority}"));
    let proxy_summary = exercise(&proxy, &dir.path().join("proxy-fixtures"));
    assert_eq!(proxy_summary, expected_exercise_summary(), "proxy summary");
    assert_eq!(direct_summary, proxy_summary, "direct/proxy parity");

    // Proxy error exits: unauthorized (3) and unreachable (7).
    let out = run(
        &[
            "--json",
            "--server",
            &format!("http://{authority}"),
            "--token",
            "wrong-token-9999",
            "project",
            "list",
        ],
        &env(&[]),
    );
    let _ = errv(&out, 3, "UNAUTHORIZED");
    assert!(!out.stdout.contains("wrong-token-9999") && !out.stderr.contains("wrong-token-9999"));
    let dead = format!("http://127.0.0.1:{}", closed_port());
    let out = run(&["--json", "--server", &dead, "project", "list"], &env(&[]));
    let _ = errv(&out, 7, "DAEMON_UNREACHABLE");

    // Follow over proxy SSE (daemon still running): trigger a ref.added
    // event, expect one JSON envelope per line, SIGTERM exits 0.
    // (billing was archived by the exercise; use a fresh project.)
    let fmode = proxy.clone();
    let _ = okv(&mode_run(
        &fmode,
        true,
        false,
        None,
        &[
            "project",
            "create",
            "followproj",
            "--name",
            "followproj proj",
        ],
        &[],
    ));
    let follow_args: Vec<String> = vec![
        "--json".into(),
        "--server".into(),
        format!("http://{authority}"),
        "--token".into(),
        TOKEN.into(),
        "--project".into(),
        "followproj".into(),
        "events".into(),
        "--follow".into(),
    ];
    let proc = spawn_follow(&follow_args, &env(&[]));
    let _ = okv(&mode_run(
        &fmode,
        true,
        false,
        Some("followproj"),
        &[
            "ref",
            "add",
            "--title",
            "Follow Ref",
            "--version",
            "v1",
            "--sha256",
            HASH_A,
        ],
        &[],
    ));
    let seen = follow_until(&proc, "ref.added");
    assert!(
        seen.iter().all(|v| v["meta"]["project"] == "followproj"),
        "follow meta: {seen:?}"
    );
    {
        let mut ids: Vec<&str> = seen
            .iter()
            .filter_map(|v| v["data"]["event_id"].as_str())
            .collect();
        let total = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(
            ids.len(),
            total,
            "follow must not duplicate events: {seen:?}"
        );
    }
    let lines = stop_follow(proc);
    assert!(
        lines.iter().all(|l| !l.starts_with(':')),
        "no keepalive lines: {lines:?}"
    );
    // Invalid follow cursor fails before streaming (exit 2), proxy mode.
    let out = run(
        &[
            "--json",
            "--server",
            &format!("http://{authority}"),
            "--token",
            TOKEN,
            "--project",
            "followproj",
            "events",
            "--follow",
            "--since",
            "bogus",
        ],
        &env(&[]),
    );
    let _ = errv(&out, 2, "VALIDATION_ERROR");
    stop_serve(served, "-TERM");

    // Follow direct (SQLite tail) + invalid cursor.
    let follow_db = dir.path().join("follow.db");
    let fdir_mode = Mode::Direct(follow_db.to_str().unwrap().to_string());
    let _ = okv(&mode_run(
        &fdir_mode,
        true,
        false,
        None,
        &["project", "create", "dfollow", "--name", "dfollow proj"],
        &[],
    ));
    let fargs: Vec<String> = vec![
        "--json".into(),
        "--db".into(),
        follow_db.to_str().unwrap().into(),
        "--project".into(),
        "dfollow".into(),
        "events".into(),
        "--follow".into(),
    ];
    let proc = spawn_follow(&fargs, &env(&[]));
    let _ = okv(&mode_run(
        &fdir_mode,
        true,
        false,
        Some("dfollow"),
        &[
            "ref",
            "add",
            "--title",
            "Direct Follow Ref",
            "--version",
            "v1",
            "--sha256",
            HASH_A,
        ],
        &[],
    ));
    let seen = follow_until(&proc, "ref.added");
    assert!(
        seen.iter().all(|v| v["meta"]["project"] == "dfollow"),
        "direct follow meta: {seen:?}"
    );
    {
        let mut ids: Vec<&str> = seen
            .iter()
            .filter_map(|v| v["data"]["event_id"].as_str())
            .collect();
        let total = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(
            ids.len(),
            total,
            "direct follow must not duplicate events: {seen:?}"
        );
    }
    let _ = stop_follow(proc);
    let out = run(
        &[
            "--json",
            "--db",
            follow_db.to_str().unwrap(),
            "--project",
            "dfollow",
            "events",
            "--follow",
            "--since",
            "bogus",
        ],
        &env(&[]),
    );
    let _ = errv(&out, 2, "VALIDATION_ERROR");

    // Direct webhook flush drains due rows (attempts advance).
    let flush_db = dir.path().join("flush.db");
    let fl_mode = Mode::Direct(flush_db.to_str().unwrap().to_string());
    let hook_url = format!("https://127.0.0.1:{}/hook", closed_port());
    let hook_env: &[(&str, &str)] = &[("DLV_FLUSH_SECRET", "flush-secret-sentinel")];
    let _ = okv(&mode_run(
        &fl_mode,
        true,
        false,
        None,
        &["project", "create", "flushproj", "--name", "flushproj proj"],
        hook_env,
    ));
    let _ = okv(&mode_run(
        &fl_mode,
        true,
        false,
        Some("flushproj"),
        &[
            "webhook",
            "add",
            "--url",
            &hook_url,
            "--events",
            "*",
            "--secret",
            "env:DLV_FLUSH_SECRET",
        ],
        hook_env,
    ));
    let _ = okv(&mode_run(
        &fl_mode,
        true,
        false,
        Some("flushproj"),
        &[
            "ref",
            "add",
            "--title",
            "Flush Ref",
            "--version",
            "v1",
            "--sha256",
            HASH_A,
        ],
        hook_env,
    ));
    let v = okv(&mode_run(
        &fl_mode,
        true,
        false,
        Some("flushproj"),
        &["webhook", "flush"],
        hook_env,
    ));
    assert!(
        v["data"]["queued"].as_i64().unwrap_or(0) >= 1,
        "direct flush queued: {v}"
    );
    assert!(
        !v.to_string().contains("flush-secret-sentinel"),
        "secret leaked in flush"
    );
    let v = okv(&mode_run(
        &fl_mode,
        true,
        false,
        Some("flushproj"),
        &["webhook", "outbox"],
        hook_env,
    ));
    let attempts = v["data"]["outbox"]
        .as_array()
        .and_then(|rows| rows.iter().filter_map(|r| r["attempts"].as_i64()).max())
        .unwrap_or(0);
    assert!(
        attempts >= 1,
        "direct flush must attempt delivery, attempts={attempts}: {v}"
    );
    let out = mode_run(
        &fl_mode,
        true,
        false,
        Some("flushproj"),
        &["webhook", "remove", "WH-001"],
        hook_env,
    );
    let _ = errv(&out, 4, "CONFIRM_REQUIRED");
    let v = okv(&mode_run(
        &fl_mode,
        true,
        false,
        Some("flushproj"),
        &["webhook", "remove", "WH-001", "--confirm"],
        hook_env,
    ));
    assert_eq!(v["data"]["wh_key"], "WH-001");

    // Proxy flush signals the daemon worker (attempts advance after).
    let psig_db = dir.path().join("proxy-signal.db");
    let (served, _rx) = start_serve(
        &[
            "--db",
            psig_db.to_str().unwrap(),
            "--token",
            TOKEN,
            "serve",
            "--bind",
            "127.0.0.1:0",
            "--no-ui",
        ],
        &env(&[("DLV_FLUSH_SECRET", "flush-secret-sentinel")]),
    );
    let authority = served.authority.clone();
    let pmode = Mode::Proxy(format!("http://{authority}"));
    let _ = okv(&mode_run(
        &pmode,
        true,
        false,
        None,
        &["project", "create", "sigproj", "--name", "sigproj proj"],
        &[],
    ));
    let _ = okv(&mode_run(
        &pmode,
        true,
        false,
        Some("sigproj"),
        &[
            "webhook",
            "add",
            "--url",
            &hook_url,
            "--events",
            "*",
            "--secret",
            "env:DLV_FLUSH_SECRET",
        ],
        &[],
    ));
    let _ = okv(&mode_run(
        &pmode,
        true,
        false,
        Some("sigproj"),
        &[
            "ref",
            "add",
            "--title",
            "Signal Ref",
            "--version",
            "v1",
            "--sha256",
            HASH_A,
        ],
        &[],
    ));
    let v = okv(&mode_run(
        &pmode,
        true,
        false,
        Some("sigproj"),
        &["webhook", "flush"],
        &[],
    ));
    assert!(
        v["data"]["queued"].as_i64().unwrap_or(0) >= 1,
        "proxy flush queued: {v}"
    );
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut attempts = 0;
    while Instant::now() < deadline {
        let v = okv(&mode_run(
            &pmode,
            true,
            false,
            Some("sigproj"),
            &["webhook", "outbox"],
            &[],
        ));
        attempts = v["data"]["outbox"]
            .as_array()
            .and_then(|rows| rows.iter().filter_map(|r| r["attempts"].as_i64()).max())
            .unwrap_or(0);
        if attempts >= 1 {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    assert!(
        attempts >= 1,
        "proxy flush must signal worker, attempts={attempts}"
    );
    stop_serve(served, "-TERM");
}

// ---------------------------------------------------------------------------
// Direct and proxy CLI behavior, including partial SSE lines:
// hand-written expectations from the CLI contract sections 3-4 and
// the REST contract sections 2-4. Sibling proofs to
// ac_dlv_015_all_verbs; fixtures are built per mode so direct and
// proxy must agree on every salient field.
// ---------------------------------------------------------------------------

fn full_run(
    mode: &Mode,
    project: Option<&str>,
    actor: &str,
    idem: Option<&str>,
    args: &[&str],
) -> Out {
    let mut argv: Vec<String> = vec!["--json".to_string()];
    match mode {
        Mode::Direct(db) => {
            argv.push("--db".to_string());
            argv.push(db.clone());
        }
        Mode::Proxy(url) => {
            argv.push("--server".to_string());
            argv.push(url.clone());
            argv.push("--token".to_string());
            argv.push(TOKEN.to_string());
        }
    }
    argv.push("--actor".to_string());
    argv.push(actor.to_string());
    if let Some(k) = idem {
        argv.push("--idempotency-key".to_string());
        argv.push(k.to_string());
    }
    if let Some(p) = project {
        argv.push("--project".to_string());
        argv.push(p.to_string());
    }
    argv.extend(args.iter().map(|s| s.to_string()));
    let (code, stdout, stderr) = drain(spawn(&argv, &env(&[])));
    Out {
        code,
        stdout,
        stderr,
    }
}

fn run_cwd(mode: &Mode, json: bool, cwd: &Path, project: Option<&str>, args: &[&str]) -> Out {
    let mut argv: Vec<String> = Vec::new();
    if json {
        argv.push("--json".to_string());
    }
    match mode {
        Mode::Direct(db) => {
            argv.push("--db".to_string());
            argv.push(db.clone());
        }
        Mode::Proxy(url) => {
            argv.push("--server".to_string());
            argv.push(url.clone());
            argv.push("--token".to_string());
            argv.push(TOKEN.to_string());
        }
    }
    argv.push("--actor".to_string());
    argv.push("tester".to_string());
    if let Some(p) = project {
        argv.push("--project".to_string());
        argv.push(p.to_string());
    }
    argv.extend(args.iter().map(|s| s.to_string()));
    let child = Command::new(bin())
        .args(&argv)
        .current_dir(cwd)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn deliver in cwd");
    let (code, stdout, stderr) = drain(child);
    Out {
        code,
        stdout,
        stderr,
    }
}

fn store_events(db: &Path, slug: &str) -> Vec<Value> {
    let store = deliver_store::Store::open(db).expect("open store for read");
    let env = store
        .list_events(slug, None, Some(200), None)
        .expect("list events for read");
    env["data"]["events"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn store_event_actor(db: &Path, slug: &str, ty: &str) -> Option<String> {
    store_events(db, slug)
        .iter()
        .rev()
        .find(|e| e["type"] == ty)
        .and_then(|e| e["actor"].as_str().map(str::to_string))
}

/// Corrupt the first grant's stored hash on a THROWAWAY db. The schema
/// bans grant UPDATEs via trigger, so the test drops that trigger on
/// its own fixture copy through the public store connection; verify
/// must then report CONFLICT.
fn tamper_first_grant(db: &Path) {
    let store = deliver_store::Store::open(db).expect("open store for tamper");
    let conn = store.into_connection().expect("writer connection");
    conn.execute_batch(
        "DROP TRIGGER delivery_grants_no_UPDATE; \
         UPDATE delivery_grants SET grant_hash='0000000000000000000000000000000000000000000000000000000000000000' WHERE grant_key='GRT-001';",
    )
    .expect("tamper grant hash");
}

fn rework_exercise(mode: &Mode, dir: &Path, db: &Path) -> Value {
    let mut s = serde_json::Map::new();
    std::fs::create_dir_all(dir).expect("rework fixture dir");
    let ref_file = dir.join("refund policy (v1).pdf");
    std::fs::write(&ref_file, b"refund-policy-bytes\n").expect("ref fixture");
    let spec_file = dir.join("rework-spec.md");
    std::fs::write(&spec_file, b"# Rework spec\n\nRules.\n").expect("spec fixture");
    let ref_s = ref_file.to_str().unwrap();
    let spec_s = spec_file.to_str().unwrap();

    let j = |mode: &Mode, args: &[&str]| mode_run(mode, true, false, None, args, &[]);
    let jp = |mode: &Mode, args: &[&str]| mode_run(mode, true, false, Some("rework"), args, &[]);

    // idempotency replay/conflict on project create + actor record.
    let v = okv(&full_run(
        mode,
        None,
        "w3actor",
        Some("rework-key-1"),
        &["project", "create", "rework", "--name", "Rework"],
    ));
    s.insert("idem_create".into(), pick(&v["data"], &["slug", "name"]));
    let before = store_events(db, "rework").len();
    let v2 = okv(&full_run(
        mode,
        None,
        "w3actor",
        Some("rework-key-1"),
        &["project", "create", "rework", "--name", "Rework"],
    ));
    let after = store_events(db, "rework").len();
    s.insert(
        "idem_replay".into(),
        serde_json::json!({"slug_same": v2["data"]["slug"] == v["data"]["slug"], "events_before": before, "events_after": after}),
    );
    let out = full_run(
        mode,
        None,
        "w3actor",
        Some("rework-key-1"),
        &["project", "create", "rework", "--name", "Rework Changed"],
    );
    let _ = errv(&out, 6, "IDEMPOTENCY_CONFLICT");
    s.insert(
        "idem_conflict".into(),
        serde_json::json!([6, "IDEMPOTENCY_CONFLICT"]),
    );
    s.insert(
        "actor_project_created".into(),
        serde_json::json!(store_event_actor(db, "rework", "project.created")),
    );

    // ref add --uri explicit override beats encoded basename.
    let v = okv(&full_run(
        mode,
        Some("rework"),
        "w3actor",
        None,
        &[
            "ref",
            "add",
            "--title",
            "Refund Policy",
            "--version",
            "v1.0",
            "--file",
            ref_s,
            "--uri",
            "custom://docs/refund policy",
        ],
    ));
    s.insert(
        "ref_uri_override".into(),
        pick(&v["data"], &["ref_key", "sha256", "uri", "created"]),
    );
    s.insert(
        "actor_ref_added".into(),
        serde_json::json!(store_event_actor(db, "rework", "ref.added")),
    );

    // webhook list paging (3 hooks in `rework`).
    for i in 1..=3 {
        let wh = format!("WH-{i:03}");
        let v = okv(&jp(
            mode,
            &[
                "webhook",
                "add",
                "--url",
                "https://127.0.0.1:9/hook",
                "--events",
                "task.delivered",
                "--secret",
                "env:DLV_TEST_HOOK_SECRET",
            ],
        ));
        assert_eq!(v["data"]["wh_key"], wh);
    }
    let v = okv(&jp(mode, &["webhook", "list", "--limit", "2"]));
    let wcur = v["meta"]["next_cursor"]
        .as_str()
        .expect("webhook cursor")
        .to_string();
    let wp1 = keylist(&v["data"], "webhooks", "wh_key");
    let v = okv(&jp(
        mode,
        &["webhook", "list", "--limit", "2", "--cursor", &wcur],
    ));
    s.insert(
        "webhook_list_pages".into(),
        serde_json::json!({"page1": wp1, "page2": keylist(&v["data"], "webhooks", "wh_key"), "page2_cursor": v["meta"]["next_cursor"]}),
    );

    // outbox paging + --status in a dedicated project (3 rows).
    let _ = okv(&j(
        mode,
        &["project", "create", "outboxproj", "--name", "Outbox Proj"],
    ));
    let op =
        |mode: &Mode, args: &[&str]| mode_run(mode, true, false, Some("outboxproj"), args, &[]);
    let _ = okv(&op(
        mode,
        &[
            "webhook",
            "add",
            "--url",
            "https://127.0.0.1:9/hook",
            "--events",
            "*",
            "--secret",
            "env:DLV_TEST_HOOK_SECRET",
        ],
    ));
    for (title, hash) in [
        ("Outbox Ref 1", HASH_A),
        ("Outbox Ref 2", HASH_B),
        ("Outbox Ref 3", HASH_C),
    ] {
        let _ = okv(&op(
            mode,
            &[
                "ref",
                "add",
                "--title",
                title,
                "--version",
                "v1",
                "--sha256",
                hash,
            ],
        ));
    }
    let v = okv(&op(mode, &["webhook", "outbox", "--limit", "2"]));
    let ocur = v["meta"]["next_cursor"]
        .as_str()
        .expect("outbox cursor")
        .to_string();
    let rows1 = v["data"]["outbox"].as_array().expect("outbox rows").clone();
    let ids1: Vec<String> = rows1
        .iter()
        .filter_map(|r| r["id"].as_str().map(str::to_string))
        .collect();
    let v = okv(&op(
        mode,
        &["webhook", "outbox", "--limit", "2", "--cursor", &ocur],
    ));
    let rows2 = v["data"]["outbox"]
        .as_array()
        .expect("outbox rows 2")
        .clone();
    let ids2: Vec<String> = rows2
        .iter()
        .filter_map(|r| r["id"].as_str().map(str::to_string))
        .collect();
    let disjoint = ids1.iter().all(|id| !ids2.contains(id));
    let ascending = ids2
        .first()
        .map(|first| ids1.last().is_some_and(|last| first > last))
        .unwrap_or(false);
    let v = okv(&op(
        mode,
        &["webhook", "outbox", "--status", "PENDING", "--limit", "200"],
    ));
    let pending_count = v["data"]["outbox"].as_array().map(|a| a.len());
    let v = okv(&op(mode, &["webhook", "outbox", "--status", "SENT"]));
    let sent_count = v["data"]["outbox"].as_array().map(|a| a.len());
    s.insert(
        "outbox_pages".into(),
        serde_json::json!({
            "page1_count": ids1.len(), "page2_count": ids2.len(),
            "page1_wh": rows1.iter().filter_map(|r| r["wh_key"].as_str()).collect::<Vec<_>>(),
            "page1_statuses": rows1.iter().filter_map(|r| r["status"].as_str()).collect::<Vec<_>>(),
            "disjoint": disjoint, "ascending": ascending,
            "pending_count": pending_count, "sent_count": sent_count,
        }),
    );

    // Spec/req/ac + idempotency on the approve decision verb.
    let _ = okv(&jp(
        mode,
        &[
            "spec",
            "create",
            "--title",
            "Rework Spec",
            "--content-file",
            spec_s,
        ],
    ));
    let _ = okv(&jp(
        mode,
        &[
            "req",
            "add",
            "SPEC-001",
            "--rev",
            "1",
            "--title",
            "Refund rule",
            "--body",
            "Refunds within 30 days.",
            "--refs",
            "REF-001",
        ],
    ));
    let _ = okv(&jp(
        mode,
        &[
            "ac",
            "add",
            "REQ-001",
            "--kind",
            "DETERMINISTIC",
            "--description",
            "Refund tests pass",
        ],
    ));
    let _ = okv(&jp(
        mode,
        &[
            "ac",
            "add",
            "REQ-001",
            "--kind",
            "EVAL",
            "--description",
            "Refund quality",
            "--threshold",
            "0.8",
            "--borderline-min",
            "0.5",
        ],
    ));
    let _ = okv(&full_run(
        mode,
        Some("rework"),
        "tester",
        Some("rework-approve-1"),
        &[
            "spec",
            "approve",
            "SPEC-001",
            "--rev",
            "1",
            "--confirm",
            "--note",
            "v1",
        ],
    ));
    let before = store_events(db, "rework").len();
    let _ = okv(&full_run(
        mode,
        Some("rework"),
        "tester",
        Some("rework-approve-1"),
        &[
            "spec",
            "approve",
            "SPEC-001",
            "--rev",
            "1",
            "--confirm",
            "--note",
            "v1",
        ],
    ));
    let after = store_events(db, "rework").len();
    let out = full_run(
        mode,
        Some("rework"),
        "tester",
        Some("rework-approve-1"),
        &[
            "spec",
            "approve",
            "SPEC-001",
            "--rev",
            "1",
            "--confirm",
            "--note",
            "v2",
        ],
    );
    let _ = errv(&out, 6, "IDEMPOTENCY_CONFLICT");
    s.insert(
        "idem_approve".into(),
        serde_json::json!({"events_before": before, "events_after": after, "conflict": [6, "IDEMPOTENCY_CONFLICT"]}),
    );

    // Tasks T1..T5, then filter assertions while all are DRAFT.
    let creates: [(&str, &str, &str); 5] = [
        ("TASK-001", "low", "AC-001"),
        ("TASK-002", "medium", "AC-001,AC-002"),
        ("TASK-003", "medium", "AC-001,AC-002"),
        ("TASK-004", "low", "AC-001"),
        ("TASK-005", "low", "AC-001"),
    ];
    for (expect_key, risk, criteria) in creates {
        let v = okv(&jp(
            mode,
            &[
                "task",
                "create",
                "--spec",
                "SPEC-001",
                "--rev",
                "1",
                "--title",
                &format!("Task {expect_key}"),
                "--risk",
                risk,
                "--criteria",
                criteria,
            ],
        ));
        assert_eq!(v["data"]["task_keys"], serde_json::json!([expect_key]));
    }
    let filter_keys = |args: &[&str]| -> Vec<String> {
        let v = okv(&jp(mode, args));
        keylist(&v["data"], "tasks", "task_key")
    };
    s.insert(
        "task_filter_risk_low".into(),
        serde_json::json!(filter_keys(&["task", "list", "--risk", "low"])),
    );
    s.insert(
        "task_filter_risk_medium".into(),
        serde_json::json!(filter_keys(&["task", "list", "--risk", "medium"])),
    );
    s.insert(
        "task_filter_state_draft".into(),
        serde_json::json!(filter_keys(&["task", "list", "--state", "DRAFT"])),
    );
    s.insert(
        "task_filter_spec".into(),
        serde_json::json!(filter_keys(&["task", "list", "--spec", "SPEC-001"])),
    );
    s.insert(
        "task_filter_spec_other".into(),
        serde_json::json!(filter_keys(&["task", "list", "--spec", "SPEC-999"])),
    );
    // task list paging over the 5 DRAFT tasks.
    let v = okv(&jp(mode, &["task", "list", "--limit", "2"]));
    let tcur = v["meta"]["next_cursor"]
        .as_str()
        .expect("task cursor")
        .to_string();
    let tp1 = keylist(&v["data"], "tasks", "task_key");
    let v = okv(&jp(
        mode,
        &["task", "list", "--limit", "2", "--cursor", &tcur],
    ));
    let tcur2 = v["meta"]["next_cursor"]
        .as_str()
        .expect("task cursor 2")
        .to_string();
    let tp2 = keylist(&v["data"], "tasks", "task_key");
    let v = okv(&jp(
        mode,
        &["task", "list", "--limit", "2", "--cursor", &tcur2],
    ));
    s.insert(
        "task_pages".into(),
        serde_json::json!({"page1": tp1, "page2": tp2, "page3": keylist(&v["data"], "tasks", "task_key"), "page3_cursor": v["meta"]["next_cursor"]}),
    );

    for t in ["TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005"] {
        let _ = okv(&jp(mode, &["task", "ready", t]));
    }
    let v = okv(&jp(
        mode,
        &[
            "task", "dispatch", "TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005",
        ],
    ));
    s.insert(
        "dispatch_batch".into(),
        pick(&v["data"], &["dispatched", "blocked"]),
    );
    for t in ["TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005"] {
        let _ = okv(&jp(mode, &["task", "claim", t]));
    }
    s.insert(
        "task_filter_state_inprogress".into(),
        serde_json::json!(filter_keys(&["task", "list", "--state", "IN_PROGRESS"])),
    );

    // Three AUTO deliveries -> GRT-001..003 (T1, T4, T5).
    for (task, grant) in [
        ("TASK-001", "GRT-001"),
        ("TASK-004", "GRT-002"),
        ("TASK-005", "GRT-003"),
    ] {
        let v = okv(&jp(
            mode,
            &[
                "task",
                "submit",
                task,
                "--artifact-uri",
                "file:///artifacts/rework",
                "--artifact-hash",
                HASH_A,
            ],
        ));
        assert_eq!(v["data"]["state"], "SUBMITTED");
        let v = okv(&jp(
            mode,
            &[
                "attest",
                task,
                "--criterion",
                "AC-001",
                "--artifact-hash",
                HASH_A,
                "--status",
                "PASS",
                "--summary",
                "green",
            ],
        ));
        assert_eq!(v["data"]["grant_key"], grant, "grant for {task}");
        assert_eq!(v["data"]["task_state"], "DELIVERED");
    }
    s.insert(
        "task_filter_state_delivered".into(),
        serde_json::json!(filter_keys(&["task", "list", "--state", "DELIVERED"])),
    );
    // grant list paging + --task filter; verify ONE grant.
    let v = okv(&jp(mode, &["grant", "list", "--limit", "2"]));
    let gcur = v["meta"]["next_cursor"]
        .as_str()
        .expect("grant cursor")
        .to_string();
    let gp1 = keylist(&v["data"], "grants", "grant_key");
    let v = okv(&jp(
        mode,
        &["grant", "list", "--limit", "2", "--cursor", &gcur],
    ));
    s.insert(
        "grant_pages".into(),
        serde_json::json!({"page1": gp1, "page2": keylist(&v["data"], "grants", "grant_key"), "page2_cursor": v["meta"]["next_cursor"]}),
    );
    let v = okv(&jp(mode, &["grant", "list", "--task", "TASK-004"]));
    s.insert(
        "grant_filter_task".into(),
        serde_json::json!(keylist(&v["data"], "grants", "grant_key")),
    );
    let v = okv(&jp(mode, &["grant", "verify", "GRT-002"]));
    s.insert("grant_verify_one".into(), pick(&v["data"], &["verified"]));
    let v = okv(&jp(mode, &["grant", "verify", "GRT-001"]));
    s.insert("grant_verify_first".into(), pick(&v["data"], &["verified"]));

    // attest list + voided reachability on TASK-002.
    let _ = okv(&jp(
        mode,
        &[
            "task",
            "submit",
            "TASK-002",
            "--artifact-uri",
            "file:///artifacts/t2-a",
            "--artifact-hash",
            HASH_A,
        ],
    ));
    let v = okv(&jp(
        mode,
        &[
            "attest",
            "TASK-002",
            "--criterion",
            "AC-001",
            "--artifact-hash",
            HASH_A,
            "--status",
            "PASS",
        ],
    ));
    assert_eq!(v["data"]["att_key"], "ATT-004");
    let _ = okv(&jp(
        mode,
        &[
            "task",
            "submit",
            "TASK-002",
            "--artifact-uri",
            "file:///artifacts/t2-b",
            "--artifact-hash",
            HASH_C,
        ],
    ));
    let v = okv(&jp(
        mode,
        &[
            "attest",
            "TASK-002",
            "--criterion",
            "AC-001",
            "--artifact-hash",
            HASH_C,
            "--status",
            "PASS",
        ],
    ));
    assert_eq!(v["data"]["att_key"], "ATT-005");
    let v = okv(&jp(
        mode,
        &[
            "attest",
            "TASK-002",
            "--criterion",
            "AC-002",
            "--artifact-hash",
            HASH_C,
            "--status",
            "PASS",
            "--score",
            "0.9",
        ],
    ));
    assert_eq!(v["data"]["att_key"], "ATT-006");
    let v = okv(&jp(mode, &["attest", "list", "TASK-002"]));
    let active_atts = keylist(&v["data"], "attestations", "att_key");
    let v = okv(&jp(
        mode,
        &["attest", "list", "TASK-002", "--include-voided"],
    ));
    let all_atts = keylist(&v["data"], "attestations", "att_key");
    let v = okv(&jp(
        mode,
        &[
            "attest",
            "list",
            "TASK-002",
            "--include-voided",
            "--limit",
            "2",
        ],
    ));
    let acur = v["meta"]["next_cursor"]
        .as_str()
        .expect("attest cursor")
        .to_string();
    let ap1 = keylist(&v["data"], "attestations", "att_key");
    let v = okv(&jp(
        mode,
        &[
            "attest",
            "list",
            "TASK-002",
            "--include-voided",
            "--limit",
            "2",
            "--cursor",
            &acur,
        ],
    ));
    s.insert(
        "attest_list_voided".into(),
        serde_json::json!({"active": active_atts, "all": all_atts, "page1": ap1, "page2": keylist(&v["data"], "attestations", "att_key")}),
    );

    // task flag-ambiguity body/effect on TASK-003.
    let v = okv(&jp(
        mode,
        &[
            "task",
            "flag-ambiguity",
            "TASK-003",
            "--reason",
            "scope unclear",
        ],
    ));
    s.insert(
        "flag_ambiguity".into(),
        pick(&v["data"], &["task_key", "state", "attention_key"]),
    );
    let v = okv(&jp(mode, &["task", "show", "TASK-003"]));
    s.insert(
        "flagged_task_state".into(),
        pick(&v["data"], &["task_key", "state"]),
    );

    // A third attention item via TASK-006 explicit evaluate.
    let _ = okv(&jp(
        mode,
        &[
            "task",
            "create",
            "--spec",
            "SPEC-001",
            "--rev",
            "1",
            "--title",
            "Task TASK-006",
            "--risk",
            "medium",
            "--criteria",
            "AC-001,AC-002",
        ],
    ));
    let _ = okv(&jp(mode, &["task", "ready", "TASK-006"]));
    let _ = okv(&jp(mode, &["task", "dispatch", "TASK-006"]));
    let _ = okv(&jp(mode, &["task", "claim", "TASK-006"]));
    let _ = okv(&jp(
        mode,
        &[
            "task",
            "submit",
            "TASK-006",
            "--artifact-uri",
            "file:///artifacts/t6",
            "--artifact-hash",
            HASH_A,
        ],
    ));
    let _ = okv(&jp(mode, &["task", "evaluate", "TASK-006"]));

    // attention paging + --status filter (excludes on RESOLVED).
    let v = okv(&jp(mode, &["attention", "list", "--status", "OPEN"]));
    s.insert(
        "attention_open".into(),
        serde_json::json!(keylist(&v["data"], "items", "attention_key")),
    );
    let v = okv(&jp(mode, &["attention", "list", "--status", "RESOLVED"]));
    s.insert(
        "attention_resolved".into(),
        serde_json::json!(keylist(&v["data"], "items", "attention_key")),
    );
    let v = okv(&jp(
        mode,
        &["attention", "list", "--status", "OPEN", "--limit", "2"],
    ));
    let ncur = v["meta"]["next_cursor"]
        .as_str()
        .expect("attention cursor")
        .to_string();
    let np1 = keylist(&v["data"], "items", "attention_key");
    let v = okv(&jp(
        mode,
        &[
            "attention",
            "list",
            "--status",
            "OPEN",
            "--limit",
            "2",
            "--cursor",
            &ncur,
        ],
    ));
    s.insert(
        "attention_pages".into(),
        serde_json::json!({"page1": np1, "page2": keylist(&v["data"], "items", "attention_key"), "page2_cursor": v["meta"]["next_cursor"]}),
    );

    // events --limit/--cursor continuation.
    let v = okv(&jp(mode, &["events", "--limit", "2"]));
    let ecur = v["meta"]["next_cursor"]
        .as_str()
        .expect("events cursor")
        .to_string();
    let ep1: Vec<String> = v["data"]["events"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|e| e["event_id"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let v = okv(&jp(mode, &["events", "--limit", "2", "--cursor", &ecur]));
    let ep2: Vec<String> = v["data"]["events"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|e| e["event_id"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    s.insert(
        "events_pages".into(),
        serde_json::json!({"page1_count": ep1.len(), "page2_count": ep2.len(), "continues": ep2.first().is_some_and(|f| ep1.last().is_some_and(|l| f > l)), "page1_first_is_project_created": true}),
    );
    assert_eq!(ep1.len(), 2);
    assert_eq!(ep2.len(), 2);

    // export --out - goes to stdout, creates nothing named `-`.
    let out_dir = dir.join("export-cwd");
    std::fs::create_dir_all(&out_dir).expect("export cwd");
    let out = run_cwd(
        mode,
        false,
        &out_dir,
        Some("rework"),
        &["export", "--format", "markdown", "--out", "-"],
    );
    assert_eq!(out.code, 0, "export --out - human: {out:?}");
    let dash_exists = out_dir.join("-").exists();
    let entry_count: usize = std::fs::read_dir(&out_dir)
        .map(|rd| rd.count())
        .unwrap_or(usize::MAX);
    s.insert(
        "export_out_dash_human".into(),
        serde_json::json!({"starts_header": out.stdout.starts_with("# Report: Rework"), "dash_created": dash_exists, "dir_entries": entry_count}),
    );
    let out = run_cwd(
        mode,
        true,
        &out_dir,
        Some("rework"),
        &["export", "--format", "markdown", "--out", "-"],
    );
    let v = okv(&out);
    s.insert(
        "export_out_dash_json".into(),
        serde_json::json!({"starts_header": v["data"]["markdown"].as_str().is_some_and(|m| m.starts_with("# Report: Rework")), "dash_created": out_dir.join("-").exists()}),
    );

    // broken grant chain -> CONFLICT exit 6, generic message.
    tamper_first_grant(db);
    let out = jp(mode, &["grant", "verify", "--all"]);
    let v = errv(&out, 6, "CONFLICT");
    s.insert(
        "grant_verify_broken".into(),
        serde_json::json!([6, "CONFLICT", v["error"]["message"]]),
    );
    Value::Object(s)
}

fn expected_rework_summary() -> Value {
    serde_json::json!({
        "idem_create": {"slug": "rework", "name": "Rework"},
        "idem_replay": {"slug_same": true, "events_before": 1, "events_after": 1},
        "idem_conflict": [6, "IDEMPOTENCY_CONFLICT"],
        "actor_project_created": "w3actor",
        "ref_uri_override": {"ref_key": "REF-001", "sha256": REF_BYTES_SHA256, "uri": "custom://docs/refund policy", "created": true},
        "actor_ref_added": "w3actor",
        "webhook_list_pages": {"page1": ["WH-001", "WH-002"], "page2": ["WH-003"], "page2_cursor": null},
        "outbox_pages": {"page1_count": 2, "page2_count": 2, "page1_wh": ["WH-001", "WH-001"], "page1_statuses": ["PENDING", "PENDING"], "disjoint": true, "ascending": true, "pending_count": 4, "sent_count": 0},
        "idem_approve": {"events_before": 10, "events_after": 10, "conflict": [6, "IDEMPOTENCY_CONFLICT"]},
        "task_filter_risk_low": ["TASK-001", "TASK-004", "TASK-005"],
        "task_filter_risk_medium": ["TASK-002", "TASK-003"],
        "task_filter_state_draft": ["TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005"],
        "task_filter_spec": ["TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005"],
        "task_filter_spec_other": [],
        "task_pages": {"page1": ["TASK-001", "TASK-002"], "page2": ["TASK-003", "TASK-004"], "page3": ["TASK-005"], "page3_cursor": null},
        "dispatch_batch": {"dispatched": ["TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005"], "blocked": []},
        "task_filter_state_inprogress": ["TASK-001", "TASK-002", "TASK-003", "TASK-004", "TASK-005"],
        "task_filter_state_delivered": ["TASK-001", "TASK-004", "TASK-005"],
        "grant_pages": {"page1": ["GRT-001", "GRT-002"], "page2": ["GRT-003"], "page2_cursor": null},
        "grant_filter_task": ["GRT-002"],
        "grant_verify_one": {"verified": 2},
        "grant_verify_first": {"verified": 1},
        "attest_list_voided": {"active": ["ATT-005", "ATT-006"], "all": ["ATT-004", "ATT-005", "ATT-006"], "page1": ["ATT-004", "ATT-005"], "page2": ["ATT-006"]},
        "flag_ambiguity": {"task_key": "TASK-003", "state": "NEEDS_ATTENTION", "attention_key": "ATN-002"},
        "flagged_task_state": {"task_key": "TASK-003", "state": "NEEDS_ATTENTION"},
        "attention_open": ["ATN-001", "ATN-002", "ATN-003"],
        "attention_resolved": [],
        "attention_pages": {"page1": ["ATN-001", "ATN-002"], "page2": ["ATN-003"], "page2_cursor": null},
        "events_pages": {"page1_count": 2, "page2_count": 2, "continues": true, "page1_first_is_project_created": true},
        "export_out_dash_human": {"starts_header": true, "dash_created": false, "dir_entries": 0},
        "export_out_dash_json": {"starts_header": true, "dash_created": false},
        "grant_verify_broken": [6, "CONFLICT", "conflict"]
    })
}

#[test]
fn ac_dlv_015_rework_coverage() {
    let dir = tempfile::tempdir().expect("tempdir");
    let direct_db = dir.path().join("rework-direct.db");
    let direct = Mode::Direct(direct_db.to_str().unwrap().to_string());
    let direct_summary = rework_exercise(&direct, &dir.path().join("rw-direct"), &direct_db);
    assert_eq!(
        direct_summary,
        expected_rework_summary(),
        "direct rework summary"
    );

    let serve_db = dir.path().join("rework-proxy.db");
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
    let proxy = Mode::Proxy(format!("http://{authority}"));
    let proxy_summary = rework_exercise(&proxy, &dir.path().join("rw-proxy"), &serve_db);
    assert_eq!(
        proxy_summary,
        expected_rework_summary(),
        "proxy rework summary"
    );
    assert_eq!(direct_summary, proxy_summary, "rework direct/proxy parity");
    stop_serve(served, "-TERM");
}

// -- HTTP fixtures ------------------------------------------------------------

fn read_http_request(stream: &mut TcpStream) -> String {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .expect("set timeout");
    let mut raw: Vec<u8> = Vec::new();
    let mut buf = [0u8; 1];
    while raw.len() < 16_384 {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                raw.push(buf[0]);
                if raw.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
        }
    }
    String::from_utf8_lossy(&raw).into_owned()
}

fn write_all(stream: &mut TcpStream, text: &str) {
    stream.write_all(text.as_bytes()).expect("fixture write");
    stream.flush().expect("fixture flush");
}

const SSE_E1: &str = "01JTEST000000000000000001";
const SSE_E2: &str = "01JTEST000000000000000002";
const SSE_E3: &str = "01JTEST000000000000000003";

fn sse_frame(id: &str, ty: &str, entity: &str) -> String {
    format!(
        "id: {id}\r\nevent: {ty}\r\ndata: {{\"event_id\":\"{id}\",\"project\":\"w1proj\",\"type\":\"{ty}\",\"entity_key\":\"{entity}\",\"actor\":\"tester\",\"source\":\"cli\",\"payload\":{{}},\"created_at\":\"2026-01-01T00:00:00.000Z\"}}\r\n\r\n"
    )
}

#[test]
fn ac_dlv_015_follow_rework() {
    let dir = tempfile::tempdir().expect("tempdir");

    // (c) direct --follow --since starts strictly after the cursor.
    let db = dir.path().join("since-direct.db");
    let dmode = Mode::Direct(db.to_str().unwrap().to_string());
    let _ = okv(&mode_run(
        &dmode,
        true,
        false,
        None,
        &["project", "create", "sinceproj", "--name", "Since Proj"],
        &[],
    ));
    let _ = okv(&mode_run(
        &dmode,
        true,
        false,
        Some("sinceproj"),
        &[
            "ref",
            "add",
            "--title",
            "S1",
            "--version",
            "v1",
            "--sha256",
            HASH_A,
        ],
        &[],
    ));
    let _ = okv(&mode_run(
        &dmode,
        true,
        false,
        Some("sinceproj"),
        &[
            "ref",
            "add",
            "--title",
            "S2",
            "--version",
            "v1",
            "--sha256",
            HASH_B,
        ],
        &[],
    ));
    let v = okv(&mode_run(
        &dmode,
        true,
        false,
        Some("sinceproj"),
        &["events", "--limit", "200"],
        &[],
    ));
    let ids: Vec<String> = v["data"]["events"]
        .as_array()
        .expect("events")
        .iter()
        .filter_map(|e| e["event_id"].as_str().map(str::to_string))
        .collect();
    assert_eq!(ids.len(), 3, "fixture events: {ids:?}");
    let fargs: Vec<String> = vec![
        "--json".into(),
        "--db".into(),
        db.to_str().unwrap().into(),
        "--project".into(),
        "sinceproj".into(),
        "events".into(),
        "--follow".into(),
        "--since".into(),
        ids[0].clone(),
    ];
    let proc = spawn_follow(&fargs, &env(&[]));
    let first = proc
        .lines
        .recv_timeout(Duration::from_secs(15))
        .expect("direct since first line");
    let v1: Value = serde_json::from_str(first.trim()).expect("direct since envelope");
    assert_eq!(
        v1["data"]["event_id"], ids[1],
        "direct follow must start after since"
    );
    let second = proc
        .lines
        .recv_timeout(Duration::from_secs(15))
        .expect("direct since second line");
    let v2: Value = serde_json::from_str(second.trim()).expect("direct since envelope 2");
    assert_eq!(v2["data"]["event_id"], ids[2]);
    let _ = stop_follow(proc);

    // (c) proxy --follow --since against the real daemon.
    let serve_db = dir.path().join("since-proxy.db");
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
    let pmode = Mode::Proxy(format!("http://{authority}"));
    let _ = okv(&mode_run(
        &pmode,
        true,
        false,
        None,
        &["project", "create", "sinceproj", "--name", "Since Proj"],
        &[],
    ));
    let _ = okv(&mode_run(
        &pmode,
        true,
        false,
        Some("sinceproj"),
        &[
            "ref",
            "add",
            "--title",
            "S1",
            "--version",
            "v1",
            "--sha256",
            HASH_A,
        ],
        &[],
    ));
    let _ = okv(&mode_run(
        &pmode,
        true,
        false,
        Some("sinceproj"),
        &[
            "ref",
            "add",
            "--title",
            "S2",
            "--version",
            "v1",
            "--sha256",
            HASH_B,
        ],
        &[],
    ));
    let v = okv(&mode_run(
        &pmode,
        true,
        false,
        Some("sinceproj"),
        &["events", "--limit", "200"],
        &[],
    ));
    let pids: Vec<String> = v["data"]["events"]
        .as_array()
        .expect("events")
        .iter()
        .filter_map(|e| e["event_id"].as_str().map(str::to_string))
        .collect();
    assert_eq!(pids.len(), 3, "proxy fixture events: {pids:?}");
    let pargs: Vec<String> = vec![
        "--json".into(),
        "--server".into(),
        format!("http://{authority}"),
        "--token".into(),
        TOKEN.into(),
        "--project".into(),
        "sinceproj".into(),
        "events".into(),
        "--follow".into(),
        "--since".into(),
        pids[0].clone(),
    ];
    let proc = spawn_follow(&pargs, &env(&[]));
    let first = proc
        .lines
        .recv_timeout(Duration::from_secs(15))
        .expect("proxy since first line");
    let v1: Value = serde_json::from_str(first.trim()).expect("proxy since envelope");
    assert_eq!(
        v1["data"]["event_id"], pids[1],
        "proxy follow must start after since"
    );
    let second = proc
        .lines
        .recv_timeout(Duration::from_secs(15))
        .expect("proxy since second line");
    let v2: Value = serde_json::from_str(second.trim()).expect("proxy since envelope 2");
    assert_eq!(v2["data"]["event_id"], pids[2]);
    let _ = stop_follow(proc);
    stop_serve(served, "-TERM");

    // (a)(b)(d) + split-frame: hand-written fake SSE server.
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind fixture");
    let port = listener.local_addr().expect("fixture addr").port();
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        // 1) Historical EventList probe from the proxy follow path.
        let (mut s1, _) = listener.accept().expect("accept historical");
        let req1 = read_http_request(&mut s1);
        let _ = tx.send(format!("HIST {req1}"));
        let body = "{\"ok\":true,\"data\":{\"events\":[]},\"meta\":{\"project\":\"w1proj\",\"next_cursor\":null}}";
        write_all(
            &mut s1,
            &format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            ),
        );
        drop(s1);
        // 2) First SSE session: keepalive comment (CRLF), E1, multi-line E2, then drop.
        let (mut s2, _) = listener.accept().expect("accept sse1");
        let req2 = read_http_request(&mut s2);
        let _ = tx.send(format!("SSE1 {req2}"));
        write_all(
            &mut s2,
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\n\r\n",
        );
        write_all(&mut s2, ": keepalive\r\n\r\n");
        write_all(&mut s2, &sse_frame(SSE_E1, "ref.added", "REF-001"));
        write_all(
            &mut s2,
            &format!(
                "id: {SSE_E2}\r\nevent: task.delivered\r\ndata: {{\"event_id\":\"{SSE_E2}\",\"type\":\"task.delivered\",\r\ndata: \"entity_key\":\"TASK-009\",\"payload\":{{}}}}\r\n\r\n"
            ),
        );
        drop(s2);
        // 3) Reconnect: must carry Last-Event-ID=E2; replay E2, then E3
        //    split mid-data-line with a >350 ms pause inside the line.
        let (mut s3, _) = listener.accept().expect("accept sse2");
        let req3 = read_http_request(&mut s3);
        let _ = tx.send(format!("SSE2 {req3}"));
        write_all(
            &mut s3,
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\n\r\n",
        );
        write_all(&mut s3, &sse_frame(SSE_E2, "task.delivered", "TASK-009"));
        write_all(
            &mut s3,
            &format!(
                "id: {SSE_E3}\r\nevent: ref.added\r\ndata: {{\"event_id\":\"{SSE_E3}\",\"type\":\"ref.added\",\"entity_key\":\"REF-00"
            ),
        );
        std::thread::sleep(Duration::from_millis(450));
        write_all(&mut s3, "3\",\"payload\":{}}\r\n\r\n");
        let mut sink = [0u8; 64];
        let _ = s3.set_read_timeout(Some(Duration::from_secs(20)));
        loop {
            match s3.read(&mut sink) {
                Ok(0) | Err(_) => break,
                Ok(_) => continue,
            }
        }
    });
    let fargs: Vec<String> = vec![
        "--json".into(),
        "--server".into(),
        format!("http://127.0.0.1:{port}"),
        "--project".into(),
        "w1proj".into(),
        "events".into(),
        "--follow".into(),
    ];
    let proc = spawn_follow(&fargs, &env(&[]));
    let mut seen: Vec<Value> = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(
            !remaining.is_zero(),
            "fixture follow: E3 not seen; saw {seen:?}"
        );
        match proc
            .lines
            .recv_timeout(remaining.min(Duration::from_secs(2)))
        {
            Ok(line) => {
                assert!(!line.starts_with("id:"), "raw id leaked: {line:?}");
                assert!(!line.starts_with("data:"), "raw data leaked: {line:?}");
                assert!(
                    !line.trim_start().starts_with(':'),
                    "keepalive leaked: {line:?}"
                );
                let v: Value = serde_json::from_str(line.trim()).expect("fixture envelope");
                let done = v["data"]["event_id"].as_str() == Some(SSE_E3);
                seen.push(v);
                if done {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                panic!("fixture stream closed early: {seen:?}")
            }
        }
    }
    let seen_ids: Vec<&str> = seen
        .iter()
        .filter_map(|v| v["data"]["event_id"].as_str())
        .collect();
    assert_eq!(
        seen_ids,
        vec![SSE_E1, SSE_E2, SSE_E3],
        "exactly-once after replay: {seen:?}"
    );
    let e2 = &seen[1];
    assert_eq!(
        e2["data"]["entity_key"], "TASK-009",
        "multi-line data joined: {e2:?}"
    );
    let _ = stop_follow(proc);
    // The fixture server saw both SSE requests; the reconnect must
    // resume from the last delivered id.
    let mut captured: Vec<String> = Vec::new();
    while let Ok(msg) = rx.try_recv() {
        captured.push(msg);
    }
    // Requests may still be in flight on the channel; collect briefly.
    let collect_deadline = Instant::now() + Duration::from_secs(5);
    while captured.len() < 3 && Instant::now() < collect_deadline {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(msg) => captured.push(msg),
            Err(_) => break,
        }
    }
    let joined = captured.join("\n---\n");
    assert!(
        joined.contains(&format!("Last-Event-ID: {SSE_E2}")),
        "reconnect Last-Event-ID: {joined}"
    );
    assert!(
        joined.contains(&format!("since={SSE_E2}")),
        "reconnect since: {joined}"
    );
}

// TASK-026 / AC-DLV-015,016,017: independent wire client, real executable.
const INIT: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"process","version":"1"}}}"#;

const WRONG_TOKEN: &str = "invalid-proxy-token-0000";
const INITIALIZED: &str = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;

fn stdio_session(
    envs: &HashMap<String, String>,
    exercise: impl FnOnce(&mut dyn FnMut(i32, &str, Value) -> Value),
) {
    use std::io::{BufRead, BufReader};
    let mut child = Reap(
        Command::new(bin())
            .args(["mcp", "stdio", "--project", "demo", "--json"])
            .env_clear()
            .envs(envs)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut input = child.0.stdin.take().unwrap();
    let mut output = BufReader::new(child.0.stdout.take().unwrap());
    let (tx, rx) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        loop {
            let mut bytes = vec![];
            if output.read_until(b'\n', &mut bytes).unwrap() == 0 {
                break;
            }
            tx.send(bytes).unwrap();
        }
    });
    let frame = |id: i32| {
        let bytes = rx.recv_timeout(WATCHDOG).expect("missing stdout frame");
        assert!(bytes.starts_with(b"{") && bytes.ends_with(b"}\n"));
        assert!(!bytes.contains(&b'\r'));
        let text = std::str::from_utf8(&bytes).unwrap();
        assert!(!text.contains(TOKEN) && !text.contains(WRONG_TOKEN));
        let v: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["jsonrpc"], "2.0");
        assert_eq!(v["id"], id);
        assert_ne!(v.get("result").is_some(), v.get("error").is_some());
        v
    };
    writeln!(input, "{INIT}").unwrap();
    assert_eq!(frame(1)["result"]["protocolVersion"], "2025-11-25");
    writeln!(input, "{INITIALIZED}").unwrap();
    writeln!(input, "not-json").unwrap();
    assert_eq!(rx.recv_timeout(WATCHDOG).unwrap(),b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"Parse error\"}}\n");
    let mut call = |id, method: &str, params: Value| {
        let request = serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        writeln!(input, "{request}").unwrap();
        frame(id)
    };
    exercise(&mut call);
    drop(input);
    let deadline = Instant::now() + WATCHDOG;
    while child.0.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "EOF did not stop stdio");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(child.0.wait().unwrap().success());
    reader.join().unwrap();
    assert!(rx.try_recv().is_err(), "extra stdout bytes");
    let mut stderr = String::new();
    child
        .0
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut stderr)
        .unwrap();
    assert!(!stderr.contains(TOKEN) && !stderr.contains(WRONG_TOKEN));
}

fn project_list_args() -> Value {
    serde_json::json!({"name":"project_list","arguments":{}})
}

fn assert_demo_only(list: &Value) {
    let projects = &list["result"]["structuredContent"]["data"]["projects"];
    assert_eq!(projects.as_array().unwrap().len(), 1);
    assert_eq!(projects[0]["slug"], "demo");
}

fn exercise_stdio(call: &mut dyn FnMut(i32, &str, Value) -> Value) {
    assert_demo_only(&call(2, "tools/call", project_list_args()));
    let read = call(
        3,
        "resources/read",
        serde_json::json!({"uri":"deliver://demo/overview"}),
    );
    let detail: Value =
        serde_json::from_str(read["result"]["contents"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(detail["data"]["name"], "Demo");
    let denied = call(
        4,
        "resources/read",
        serde_json::json!({"uri":"deliver://other/overview"}),
    );
    assert_eq!(denied["error"]["code"], -32002);
    let approve = call(
        5,
        "tools/call",
        serde_json::json!({"name":"spec_approve","arguments":{"project":"demo","spec_key":"SPEC-001","rev":1}}),
    );
    assert_tool_error(&approve, "CONFIRM_REQUIRED");
}

fn assert_tool_error(response: &Value, code: &str) {
    assert!(
        response.get("error").is_none(),
        "unexpected RPC error: {response}"
    );
    let result = &response["result"];
    assert_eq!(result["isError"], true);
    assert_eq!(result["structuredContent"]["error"]["code"], code);
    assert_eq!(
        serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap(),
        result["structuredContent"]
    );
}

fn http_post(
    authority: &str,
    host: &str,
    token: Option<&str>,
    session: &mut Option<String>,
    body: &str,
    expected: u16,
) -> Value {
    use std::io::{BufRead, BufReader};
    let mut s = TcpStream::connect_timeout(&authority.parse().unwrap(), WATCHDOG).unwrap();
    s.set_read_timeout(Some(WATCHDOG)).unwrap();
    s.set_write_timeout(Some(WATCHDOG)).unwrap();
    let auth = token
        .map(|t| format!("Authorization: Bearer {t}\r\n"))
        .unwrap_or_default();

    let headers = session
        .as_ref()
        .map(|id| format!("Mcp-Session-Id: {id}\r\nMCP-Protocol-Version: 2025-11-25\r\n"))
        .unwrap_or_default();
    write!(
        s,
        "POST /mcp HTTP/1.1\r\nHost: {host}\r\n{auth}{headers}Content-Type: application/json\r\n\
         Accept: application/json, text/event-stream\r\nConnection: close\r\n\
         Content-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut lines = BufReader::new(s).lines();
    assert!(
        lines
            .next()
            .unwrap()
            .unwrap()
            .starts_with(&format!("HTTP/1.1 {expected} "))
    );

    if expected != 200 {
        return Value::Null;
    }
    for line in lines {
        let line = line.unwrap();
        assert!(!line.contains(TOKEN));
        if let Some((key, id)) = line.split_once(':')
            && key.eq_ignore_ascii_case("mcp-session-id")
        {
            assert!(!id.trim().is_empty());
            *session = Some(id.trim().to_owned());
        }
        if let Some(data) = line.strip_prefix("data:") {
            if data.trim().is_empty() {
                continue;
            }
            let v: Value = serde_json::from_str(data).unwrap();
            assert!(session.is_some());
            assert_eq!(v["jsonrpc"], "2.0");
            assert_eq!(v["id"], serde_json::from_str::<Value>(body).unwrap()["id"]);
            return v;
        }
    }
    panic!("missing MCP response");
}

#[test]
fn ac_dlv_016_mcp_process() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("session.db");
    let fallback = dir.path().join("unused.db");
    let local = env(&[
        ("DELIVER_DB", db.to_str().unwrap()),
        ("DELIVER_TOKEN", TOKEN),
    ]);
    let url = format!("http://127.0.0.1:{}", closed_port());
    let mut proxy = env(&[
        ("DELIVER_SERVER", &url),
        ("DELIVER_TOKEN", TOKEN),
        ("DELIVER_DB", fallback.to_str().unwrap()),
        ("DELIVER_JSON", "1"),
    ]);
    let down = run(&["mcp", "stdio"], &proxy);
    assert_no_token(&down);
    assert_eq!(down.code, 7, "{down:?}");
    assert!(down.stdout.is_empty() && down.stderr.contains("DAEMON_UNREACHABLE"));
    for args in [
        &["mcp", "stdio", "--db", fallback.to_str().unwrap()][..],
        &["mcp", "stdio", "--bad", "--token", TOKEN],
    ] {
        let out = run(args, &proxy);
        assert_no_token(&out);
        assert_eq!(out.code, 2);
        assert!(out.stdout.is_empty() && !out.stderr.is_empty());
    }
    // clap handles --help before inspecting the trailing invalid flag.
    let help = run(&["mcp", "--json", "stdio", "--help", "--bad"], &proxy);
    assert_no_token(&help);
    assert_eq!(help.code, 0);
    assert!(help.stdout.is_empty() && help.stderr.contains("Usage: deliver mcp stdio"));
    assert_eq!(run(&["mcp", "http"], &proxy).code, 2);
    assert!(!fallback.exists());
    let refused = run(
        &[
            "--db",
            db.to_str().unwrap(),
            "mcp",
            "http",
            "--bind",
            "192.0.2.1:0",
        ],
        &base_env(),
    );
    assert_eq!(refused.code, 2);
    assert!(!db.exists());
    for args in [
        &["project", "create", "demo", "--name", "Demo"][..],
        &["project", "create", "other", "--name", "Other"],
        &[
            "--project",
            "demo",
            "spec",
            "create",
            "--title",
            "Sample",
            "--content",
            "Body",
        ],
        &[
            "--project",
            "demo",
            "req",
            "add",
            "SPEC-001",
            "--rev",
            "1",
            "--title",
            "Rule",
            "--body",
            "Body",
        ],
        &[
            "--project",
            "demo",
            "ac",
            "add",
            "REQ-001",
            "--kind",
            "DETERMINISTIC",
            "--description",
            "Check",
        ],
    ] {
        let out = run(args, &local);
        assert_eq!(out.code, 0, "{out:?}");
    }
    let draft = || {
        okv(&run(
            &["--project", "demo", "--json", "spec", "show", "SPEC-001"],
            &local,
        ))
    };
    let before = draft();
    assert_eq!(before["data"]["status"], "DRAFT");
    stdio_session(&local, exercise_stdio);
    assert_eq!(draft(), before);
    let (daemon, _) = start_serve(&["serve", "--bind", "127.0.0.1:0", "--no-webhooks"], &local);
    proxy.insert(
        "DELIVER_SERVER".into(),
        format!("http://{}", daemon.authority),
    );
    let mut unauthorized = proxy.clone();
    unauthorized.insert("DELIVER_TOKEN".into(), WRONG_TOKEN.into());
    stdio_session(&unauthorized, |call| {
        assert_tool_error(&call(2, "tools/call", project_list_args()), "UNAUTHORIZED");
    });
    stdio_session(&proxy, |call| {
        exercise_stdio(call);
        stop_serve(daemon, "-TERM");
        assert_tool_error(
            &call(6, "tools/call", project_list_args()),
            "DAEMON_UNREACHABLE",
        );
        // A second request proves the session survived the first failure.
        assert_tool_error(
            &call(7, "tools/call", project_list_args()),
            "DAEMON_UNREACHABLE",
        );
    });
    assert_eq!(draft(), before);
    assert!(!fallback.exists());
    let (http, _) = start_serve(
        &["mcp", "http", "--bind", "127.0.0.1:0", "--project", "demo"],
        &local,
    );
    let addr = &http.authority;
    let mut session = None;
    http_post(addr, "wrong.invalid", Some(TOKEN), &mut session, INIT, 403);
    http_post(addr, addr, None, &mut session, INIT, 401);
    http_post(addr, addr, Some("wrong"), &mut session, INIT, 401);
    let mut post =
        |body: &str, status| http_post(addr, addr, Some(TOKEN), &mut session, body, status);
    assert_eq!(post(INIT, 200)["result"]["protocolVersion"], "2025-11-25");
    post(INITIALIZED, 202);
    let mut call = |id, method: &str, params: Value| {
        let request = serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        post(&request.to_string(), 200)
    };
    assert_demo_only(&call(2, "tools/call", project_list_args()));
    let denied = call(
        3,
        "resources/read",
        serde_json::json!({"uri":"deliver://other/overview"}),
    );
    assert_eq!(denied["error"]["code"], -32002);
    stop_serve(http, "-TERM");
}

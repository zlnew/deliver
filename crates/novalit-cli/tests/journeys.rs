//! TASK-032: real process boundaries, private SQLite files and loopback only.
use novalit_store::Store;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};
const LIMIT: Duration = Duration::from_secs(15);
const H1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const H2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn lines(pipe: impl std::io::Read + Send + 'static) -> Receiver<String> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(pipe).lines() {
            if tx.send(line.unwrap()).is_err() {
                break;
            }
        }
    });
    rx
}
fn wait(mut ready: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < LIMIT, "watchdog expired");
        thread::sleep(Duration::from_millis(5));
    }
}
struct Lab {
    dir: tempfile::TempDir,
    db: PathBuf,
}
impl Lab {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("check.log"), "3 checks passed").unwrap();
        let db = dir.path().join("test.db");
        let lab = Self { dir, db };
        lab.ok("project create billing --name Billing");
        lab
    }
    fn cmd(&self, server: Option<&str>) -> Command {
        assert_eq!(self.db.parent(), Some(self.dir.path()));
        let mut c = Command::new(env!("CARGO_BIN_EXE_novalit"));
        c.current_dir(self.dir.path())
            .env_clear()
            .env("NOVALIT_PROJECT", "billing")
            .env("NOVALIT_ACTOR", "tester");
        if let Some(url) = server {
            assert!(url.starts_with("http://127.0.0.1:"));
            c.args(["--server", url]);
        } else {
            c.arg("--db").arg(&self.db);
        }
        c
    }
    fn run(&self, server: Option<&str>, args: &str, code: i32) -> String {
        let mut p = Process(
            self.cmd(server)
                .args(args.split_ascii_whitespace())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let out = lines(p.0.stdout.take().unwrap());
        let err = lines(p.0.stderr.take().unwrap());
        wait(|| p.0.try_wait().unwrap().is_some());
        let stdout = out.into_iter().collect::<Vec<_>>().join("\n");
        let stderr = err.into_iter().collect::<Vec<_>>().join("\n");
        assert_eq!(
            p.0.wait().unwrap().code(),
            Some(code),
            "{args}: {stdout} {stderr}"
        );
        if code != 0 && !args.starts_with("--json") {
            stderr
        } else {
            stdout
        }
    }
    fn json(&self, server: Option<&str>, args: &str, code: i32) -> Value {
        let raw = self.run(server, &format!("--json {args}"), code);
        serde_json::from_str(&raw).unwrap()
    }
    fn ok(&self, args: &str) -> Value {
        self.json(None, args, 0)["data"].take()
    }
    fn serve(&self) -> (Process, String) {
        let mut p = Process(
            self.cmd(None)
                .args(["serve", "--bind", "127.0.0.1:0", "--no-webhooks"])
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let line = lines(p.0.stderr.take().unwrap())
            .recv_timeout(LIMIT)
            .unwrap();
        let url = line.strip_prefix("listening on ").expect(&line).to_string();
        (p, url)
    }
    fn setup(&self, criteria: &str, n: usize) {
        self.ok("spec create --title Billing --content refunds");
        self.ok("req add SPEC-001 --rev 1 --title Refund --body refund");
        for kind in ["PROOF", "PROOF"] {
            self.ok(&format!("ac add REQ-001 --kind {kind} --description check"));
        }
        self.ok("spec approve SPEC-001 --rev 1 --confirm");
        for i in 1..=n {
            self.ok(&format!(
                "task create --spec SPEC-001 --rev 1 --title Work{i} --criteria {criteria}"
            ));
        }
    }
    fn submit(&self, i: u8) {
        self.ok(&format!(
            "task submit TASK-{i:03} --artifact-uri urn:test --artifact-hash {H1}"
        ));
    }
    fn finish_task(&self, i: u8) {
        self.submit(i);
        assert_eq!(
            self.ok(&format!(
                "attest TASK-{i:03} --criterion AC-001 --artifact-hash {H1} --status PASS --light check.log"
            ))["grant_key"],
            format!("GRT-{i:03}")
        );
    }
}

#[test]
fn ac_dlv_014_015_first_broken_grant() {
    let mut lab = Lab::new();
    lab.setup("AC-001", 3);
    for i in 1..=3 {
        lab.finish_task(i);
    }
    assert_eq!(lab.ok("grant verify --all"), json!({"verified":3}));
    assert_eq!(lab.ok("grant show GRT-001")["prev_hash"], "GENESIS");
    let copy = lab.dir.path().join("copy.db");
    let db = Store::open(&lab.db).unwrap().into_connection().unwrap();
    db.execute("VACUUM INTO ?", [copy.to_str().unwrap()])
        .unwrap();
    drop(db);
    lab.db = copy;
    Store::open(&lab.db).unwrap().into_connection().unwrap().execute_batch(
 "DROP TRIGGER delivery_grants_no_UPDATE; UPDATE delivery_grants SET grant_hash=lower(hex(zeroblob(31))) || '0' || substr(grant_key,-1) WHERE grant_key IN ('GRT-002','GRT-003');").unwrap();
    let (_server, url) = lab.serve();
    let mut observed = vec![];
    for backend in [None, Some(url.as_str())] {
        let args = "grant verify --all";
        let e = lab.json(backend, args, 6);
        assert_eq!(e["error"]["code"], "CONFLICT");
        let stderr = lab.run(backend, args, 6);
        assert!(stderr.starts_with("error[CONFLICT]:"));
        observed.push((e["error"]["details"].clone(), stderr.contains("GRT-002")));
    }
    assert_eq!(observed, vec![(json!({"grant_key":"GRT-002"}), true); 2]);
}

impl Lab {
    fn conn(&self) -> novalit_store::db::Connection {
        Store::open(&self.db).unwrap().into_connection().unwrap()
    }
    fn count(&self, sql: &str) -> i64 {
        self.conn().query_row(sql, [], |r| r.get(0)).unwrap()
    }
    fn hook(&self, url: &str) {
        self.ok(&format!(
            "webhook add --url {url} --events task.delivered --secret env:JOURNEY_HOOK"
        ));
    }
}

#[test]
fn ac_dlv_009_rebind() {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", 1);
    lab.submit(1);
    let receipt = |ac, hash, status| {
        format!(
            "attest TASK-001 --criterion {ac} --artifact-hash {hash} --status {status} --light check.log"
        )
    };
    lab.ok(&receipt("AC-001", H1, "PASS"));
    assert_eq!(lab.ok(&receipt("AC-002", H1, "FAIL"))["task_state"], "OPEN");
    lab.ok(&format!(
        "task submit TASK-001 --artifact-uri urn:fixed --artifact-hash {H2}"
    ));
    let history = lab.ok("attest list TASK-001 --include-voided");
    let rows = history["attestations"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        assert_eq!(row["void_reason"], "ARTIFACT_HASH_CHANGED");
        assert!(row["voided_at"].is_string());
    }
    assert_eq!(
        lab.json(None, &receipt("AC-001", H1, "PASS"), 6)["error"]["code"],
        "ARTIFACT_HASH_MISMATCH"
    );
    assert_eq!(lab.ok(&receipt("AC-001", H2, "PASS"))["task_state"], "OPEN");
    assert_eq!(
        lab.ok(&receipt("AC-002", H2, "PASS"))["grant_key"],
        "GRT-001"
    );
    assert_eq!(lab.ok("grant show GRT-001")["artifact_hash"], H2);
}

#[test]
fn ac_dlv_005_006_drift() {
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    lab.finish_task(1);
    lab.ok("task create --spec SPEC-001 --rev 1 --title Later --criteria AC-001,AC-002");
    lab.submit(2);
    lab.ok(&format!(
        "attest TASK-002 --criterion AC-001 --artifact-hash {H1} --status PASS --light check.log"
    ));
    lab.ok("spec draft-rev SPEC-001 --content updated");
    lab.ok("spec approve SPEC-001 --rev 2 --confirm");
    let old = lab.ok("task show TASK-001");
    assert_eq!(old["state"], "DELIVERED");
    assert_eq!(old["rev"], 1);
    let task = lab.ok("task show TASK-002");
    assert_eq!(task["state"], "NEEDS_ATTENTION");
    assert_eq!(task["spec_drift_rev"], 2);
    assert_eq!(
        lab.ok("attention show ATN-001")["reasons"][0]["code"],
        "SPEC_DRIFT"
    );
    lab.ok("attention resolve ATN-001 --decision REPIN_SPEC --to-rev 2 --criteria AC-003,AC-004 --confirm");
    let task = lab.ok("task show TASK-002");
    assert_eq!(task["state"], "OPEN");
    assert_eq!(task["rev"], 2);
    assert_eq!(task["spec_drift_flag"], false);
    for field in [
        "submitted_by",
        "artifact_hash",
        "artifact_uri",
        "spec_drift_rev",
    ] {
        assert_eq!(task.get(field), Some(&Value::Null));
    }
    assert_eq!(
        lab.ok("attest list TASK-002 --include-voided")["attestations"][0]["void_reason"],
        "REPIN_SPEC"
    );
    assert_eq!(lab.ok("grant verify --all")["verified"], 1);
}

// Expect: 100-continue distinguishes an accepted request from an unstarted client.
fn pending_attestation(
    lab: &Lab,
    url: &str,
) -> (novalit_store::db::Connection, std::net::TcpStream) {
    use std::net::TcpStream;
    let lock = lab.conn();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let addr = url.strip_prefix("http://").unwrap();
    let mut stream = TcpStream::connect_timeout(&addr.parse().unwrap(), LIMIT).unwrap();
    stream.set_read_timeout(Some(LIMIT)).unwrap();
    stream.set_write_timeout(Some(LIMIT)).unwrap();
    let body = json!({"ac_key":"AC-001","artifact_hash":H1,"status":"PASS","light":{"text":"3 checks passed"}}).to_string();
    write!(stream,"POST /api/v1/projects/billing/tasks/TASK-001/attestations HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nExpect: 100-continue\r\nIdempotency-Key: crash-proof\r\n\r\n",body.len()).unwrap();
    assert_eq!(
        BufReader::new(&stream).lines().next().unwrap().unwrap(),
        "HTTP/1.1 100 Continue"
    );
    stream.write_all(body.as_bytes()).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_millis(150)))
        .unwrap();
    assert!(
        matches!(stream.peek(&mut [0]),Err(e) if matches!(e.kind(),std::io::ErrorKind::WouldBlock|std::io::ErrorKind::TimedOut))
    );
    (lock, stream)
}

#[cfg(unix)]
#[test]
fn ac_063_shutdown_during_write() {
    for release in [true, false] {
        let lab = Lab::new();
        lab.setup("AC-001", 1);
        lab.submit(1);
        let (mut daemon, url) = lab.serve();
        let (lock, _stream) = pending_attestation(&lab, &url);
        let start = Instant::now();
        assert!(
            Command::new("kill")
                .arg("-TERM")
                .arg(daemon.0.id().to_string())
                .status()
                .unwrap()
                .success()
        );
        if release {
            thread::sleep(Duration::from_millis(200));
            lock.execute_batch("ROLLBACK").unwrap();
        }
        wait(|| {
            assert!(start.elapsed() < Duration::from_secs(3));
            daemon.0.try_wait().unwrap().is_some()
        });
        assert!(daemon.0.wait().unwrap().success());
        drop(lock);
        let copies = i64::from(release);
        assert_eq!(lab.ok("grant verify --all")["verified"], copies);
        for table in ["attestations", "delivery_grants"] {
            assert_eq!(lab.count(&format!("SELECT count(*) FROM {table}")), copies);
        }
        for ty in ["attestation.submitted", "grant.issued", "task.delivered"] {
            assert_eq!(
                lab.count(&format!("SELECT count(*) FROM events WHERE type='{ty}'")),
                copies
            );
        }
    }
}

#[test]
fn ac_dlv_014_020_021_crash_reopen() {
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    lab.submit(1);
    lab.hook("https://127.0.0.1/hook");
    let n = lab.count("SELECT count(*) FROM events");
    let check = |copies: i64| {
        assert_eq!(lab.ok("grant verify --all")["verified"], copies);
        for table in ["attestations", "delivery_grants", "webhook_outbox"] {
            assert_eq!(lab.count(&format!("SELECT count(*) FROM {table}")), copies);
        }
        for ty in ["attestation.submitted", "grant.issued", "task.delivered"] {
            assert_eq!(
                lab.count(&format!("SELECT count(*) FROM events WHERE type='{ty}'")),
                copies
            );
        }
        assert_eq!(lab.count("SELECT count(*) FROM webhook_outbox o JOIN events e ON e.id=o.event_id WHERE e.type='task.delivered' AND o.status='PENDING'"),copies);
    };
    // Hold SQLite's writer lock through SIGKILL.
    let (daemon, url) = lab.serve();
    let (lock, _stream) = pending_attestation(&lab, &url);
    drop(daemon);
    drop(lock);
    check(0);
    assert_eq!(lab.count("SELECT count(*) FROM events"), n);
    let args = format!(
        "attest TASK-001 --criterion AC-001 --artifact-hash {H1} --status PASS --light check.log --idempotency-key crash-proof"
    );
    let (daemon, url) = lab.serve();
    let reply = lab.json(Some(&url), &args, 0);
    drop(daemon);
    assert_eq!(reply["data"]["grant_key"], "GRT-001");
    check(1);
    let n = lab.count("SELECT count(*) FROM events");
    let (_daemon, url) = lab.serve();
    assert_eq!(lab.json(Some(&url), &args, 0), reply);
    assert_eq!(lab.count("SELECT count(*) FROM events"), n);
    check(1);
}

#[test]
fn ac_dlv_015_writer_timing() {
    use novalit_core::types::ActorSource;
    use std::sync::OnceLock;
    let lab = Lab::new();
    let entered = std::sync::Arc::new(OnceLock::new());
    let mark = entered.clone();
    // Store samples its clock immediately after BEGIN IMMEDIATE.
    let db = Store::open(&lab.db).unwrap().with_clock(move || {
        mark.get_or_init(Instant::now);
        std::time::SystemTime::now().into()
    });
    let start = Instant::now();
    db.create_spec(
        novalit_store::Audit {
            actor: "builder",
            source: ActorSource::Cli,
            key: None,
        },
        "billing",
        "Billing",
        "refund",
    )
    .unwrap();
    let end = Instant::now();
    let acquired = *entered.get().unwrap();
    let queue = acquired - start;
    let tx = end - acquired;
    let (_daemon, url) = lab.serve();
    let start = Instant::now();
    lab.json(Some(&url), "spec create --title Other --content other", 0);
    let proxy = start.elapsed();
    eprintln!(
        "writer queue+begin={queue:?}, transaction+commit={tx:?}, transaction <1ms={}, separate CLI+HTTP round trip={proxy:?}",
        tx < Duration::from_millis(1)
    );
    assert!(queue < LIMIT && tx < LIMIT && proxy < LIMIT);
}

// Use the same newline-delimited MCP transport as contract.rs. One
// connection spans approval and dispatch by separate CLI processes.
struct Mcp {
    p: Process,
    rx: Receiver<String>,
    id: u32,
}
impl Mcp {
    fn start(lab: &Lab) -> Self {
        let mut p = Process(
            lab.cmd(None)
                .args(["mcp", "stdio"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let rx = lines(p.0.stdout.take().unwrap());
        let mut m = Self { p, rx, id: 0 };
        m.rpc("initialize",json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"journey","version":"1"}}));
        writeln!(
            m.p.0.stdin.as_mut().unwrap(),
            "{}",
            json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        )
        .unwrap();
        m
    }
    fn rpc(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        writeln!(
            self.p.0.stdin.as_mut().unwrap(),
            "{}",
            json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params})
        )
        .unwrap();
        let v: Value = serde_json::from_str(&self.rx.recv_timeout(LIMIT).unwrap()).unwrap();
        assert_eq!(v["id"], self.id, "{v}");
        assert!(v["result"].is_object(), "{v}");
        v["result"].clone()
    }
    fn tool(&mut self, name: &str, mut arguments: Value) -> Value {
        arguments["project"] = json!("billing");
        let v = self.rpc("tools/call", json!({"name":name,"arguments":arguments}));
        let reply = &v["structuredContent"];
        assert_eq!(reply["ok"], true, "{name}: {v}");
        reply["data"].clone()
    }
}

#[test]
fn ac_dlv_014_end_to_end() {
    let lab = Lab::new();
    let mut m = Mcp::start(&lab);
    m.tool("spec_draft", json!({"title":"Billing","content":"Refund"}));
    m.tool(
        "req_upsert",
        json!({"spec_key":"SPEC-001","rev":1,"title":"Refund","body":"Refunds"}),
    );
    m.tool(
        "criteria_set",
        json!({"req_key":"REQ-001","mode":"append","criteria":[
 {"kind":"PROOF","description":"Matches policy"},
 {"kind":"PROOF","description":"Tests pass"},
 {"kind":"PROOF","description":"Quality"}]}),
    );
    lab.ok("spec approve SPEC-001 --rev 1 --confirm");
    m.tool(
        "task_plan",
        json!({"spec_key":"SPEC-001","rev":1,"tasks":[
 {"title":"Refund","ac_keys":["AC-001","AC-002","AC-003"]},
 {"title":"Credit","ac_keys":["AC-001"]},
 {"title":"Notify","ac_keys":["AC-002"]}]}),
    );
    let (daemon, url) = lab.serve();
    m.tool(
        "task_submit_artifact",
        json!({"task_key":"TASK-001","artifact_uri":"urn:refund","artifact_hash":H1}),
    );
    for ac in ["AC-001", "AC-002"] {
        let v = lab.json(
            Some(&url),
            &format!("attest TASK-001 --criterion {ac} --artifact-hash {H1} --status PASS --light check.log"),
            0,
        );
        assert_eq!(v["data"]["task_state"], "OPEN");
    }
    drop(daemon);
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    lab.hook(&format!("https://127.0.0.1:{port}/hook"));
    let last = m.tool(
        "attest_submit",
        json!({"task_key":"TASK-001","ac_key":"AC-003","artifact_hash":H1,"status":"PASS","light":"3 checks passed"}),
    );
    assert_eq!(last["grant_key"], "GRT-001");
    assert_eq!(last["task_state"], "DELIVERED");
    assert_eq!(
        lab.count("SELECT count(*) FROM webhook_outbox WHERE status='PENDING' AND attempts=0"),
        1
    );
    let grant = lab.ok("grant show GRT-001");
    assert_eq!(grant["mode"], "AUTO");
    assert_eq!(grant["prev_hash"], "GENESIS");
    assert_eq!(grant["artifact_hash"], H1);
    assert_eq!(lab.ok("grant verify --all")["verified"], 1);
    drain_signed(&lab, port);
}

fn drain_signed(lab: &Lab, port: u16) {
    use novalit_server::webhooks::{WebhookConfig, WebhookMode, WebhookWorker};
    let mut receiver = Process(
        Command::new("node")
            .arg("-e")
            .arg(include_str!("support/receiver.cjs"))
            .arg(port.to_string())
            .current_dir(lab.dir.path())
            .env_clear()
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let rx = lines(receiver.0.stdout.take().unwrap());
    let cert: Vec<u8> = serde_json::from_str(&rx.recv_timeout(LIMIT).unwrap()).unwrap();
    let cfg = WebhookConfig {
        extra_root_certs_der: vec![cert],
        secret_lookup: std::sync::Arc::new(|name| {
            (name == "JOURNEY_HOOK").then(|| "fixture".to_string())
        }),
        ..Default::default()
    };
    let store = std::sync::Arc::new(Store::open(&lab.db).unwrap());
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(LIMIT, async {
                let worker = WebhookWorker::spawn(store.clone(), cfg, WebhookMode::Enabled)
                    .unwrap()
                    .unwrap();
                loop {
                    let rows = store.list_outbox("billing", None, 10, None).unwrap();
                    if rows["data"]["outbox"][0]["status"] == "SENT" {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                worker.shutdown().await.unwrap();
            })
            .await
            .unwrap();
        });
    assert_eq!(rx.recv_timeout(LIMIT).unwrap(), "verified");
    assert_eq!(lab.count("SELECT count(*) FROM webhook_outbox WHERE status='SENT' AND attempts=1 AND sent_at IS NOT NULL AND lease_token IS NULL AND lease_until IS NULL"),1);
    wait(|| receiver.0.try_wait().unwrap().is_some());
    assert!(receiver.0.wait().unwrap().success());
}

#[test]
fn ac_dlv_021_exhaust_and_retry_enabled_only() {
    use novalit_core::types::ActorSource;
    use novalit_store::Audit;
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    for path in ["one", "two"] {
        lab.hook(&format!("https://127.0.0.1/{path}"));
    }
    lab.finish_task(1);
    // Missing env reference is a deterministic send failure. Flush moves
    // only the due time forward; the real worker counts each attempt.
    for _ in 0..6 {
        lab.ok("webhook flush");
    }
    assert_eq!(
        lab.count("SELECT count(*) FROM webhook_outbox WHERE status='DEAD' AND attempts=6"),
        2
    );
    lab.ok("webhook remove WH-002 --confirm");
    let db = Store::open(&lab.db).unwrap();
    let audit = Audit {
        actor: "operator",
        source: ActorSource::Cli,
        key: None,
    };
    for (retry, queued) in [(false, 0), (true, 1)] {
        assert_eq!(
            db.flush_webhooks(audit, "billing", retry).unwrap().body["data"]["queued"],
            queued
        );
    }
    assert_eq!(lab.count("SELECT count(*) FROM webhook_outbox o JOIN webhooks h ON h.id=o.webhook_id WHERE h.enabled AND o.status='PENDING' AND attempts=0 AND last_error IS NULL"),1);
    assert_eq!(lab.count("SELECT count(*) FROM webhook_outbox o JOIN webhooks h ON h.id=o.webhook_id WHERE NOT h.enabled AND o.status='DEAD' AND attempts=6"),1);
}

#[cfg(unix)]
#[test]
fn a3_nonregular_text_file() {
    let lab = Lab::new();
    assert!(
        Command::new("mkfifo")
            .arg(lab.dir.path().join("pipe"))
            .status()
            .unwrap()
            .success()
    );
    // Lab::run has a watchdog and kills the process on timeout.
    for file in ["pipe", ".", "/dev/null"] {
        let result = lab.json(
            None,
            &format!(
                "task submit TASK-001 --artifact-uri out --artifact-hash {H1} --text-file {file}"
            ),
            2,
        );
        assert_eq!(result["error"]["code"], "VALIDATION_ERROR");
        assert_eq!(result["error"]["message"], "invalid artifact text file");
    }
}

#[test]
fn a3_text_file() {
    let lab = Lab::new();
    let help = lab
        .run(None, "task submit --help", 0)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    assert!(help.contains("The text is stored with the task and shown to reviewers. Once the task is finished it cannot be deleted. Never include secrets."));
    lab.setup("AC-001", 1);
    let (_server, url) = lab.serve();
    let path = lab.dir.path().join("copy.txt");
    for mode in [None, Some(url.as_str())] {
        let submit = |hash: &str, file: &str, exit| {
            lab.json(mode,&format!("task submit TASK-001 --artifact-uri out/a.txt --artifact-hash {hash} --text-file {file}"),exit)
        };
        for file in ["missing", "-"] {
            submit(H1, file, 2);
        }
        for bytes in [vec![255], vec![0], vec![1; 262144], vec![65; 262145]] {
            std::fs::write(&path, &bytes).unwrap();
            let error = submit(H1, "copy.txt", 2);
            if bytes == [0] || bytes.len() > 262144 {
                assert_eq!(
                    error["error"]["details"],
                    json!({"field":"artifact_text","limit_bytes":262144})
                );
            }
        }
        for text in [String::new(), "é".repeat(131072)] {
            std::fs::write(&path, &text).unwrap();
            let mismatch = submit(H1, "copy.txt", 6);
            assert_eq!(
                mismatch["error"]["details"],
                json!({"field":"artifact_text","expected":H1,"received":novalit_core::canonical::sha256_hex(text.as_bytes()).to_string()})
            );
            assert_eq!(mismatch["error"]["code"], "ARTIFACT_HASH_MISMATCH");
            let hash = novalit_core::canonical::sha256_hex(text.as_bytes()).to_string();
            submit(&hash, "copy.txt", 0);
            assert_eq!(
                lab.json(mode, "task show TASK-001", 0)["data"]["file"]["size_bytes"],
                text.len()
            );
        }
    }
}

#[test]
fn accept_race_and_replay() {
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    lab.submit(1);
    lab.ok("project create other --name Other");
    let (_server, url) = lab.serve();
    for cmd in [
        "task show TASK-001",
        "task accept TASK-001 --comment gap --confirm",
    ] {
        assert_eq!(
            lab.json(Some(&url), &format!("--project other {cmd}"), 5)["error"]["code"],
            "NOT_FOUND"
        );
    }
    let args = |agent| {
        format!(
            "task accept TASK-001 --comment gap --confirm --actor {agent} --idempotency-key race-{agent}"
        )
    };
    let barrier = std::sync::Barrier::new(2);
    let race = |agent| {
        barrier.wait();
        let mut p = Process(
            lab.cmd(Some(&url))
                .arg("--json")
                .args(args(agent).split_whitespace())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        wait(|| p.0.try_wait().unwrap().is_some());
        let v: Value = serde_json::from_reader(p.0.stdout.take().unwrap()).unwrap();
        (p.0.wait().unwrap().code().unwrap(), agent, v)
    };
    let mut results = thread::scope(|s| {
        let a = s.spawn(|| race("alice"));
        [race("bob"), a.join().unwrap()]
    });
    results.sort_by_key(|r| r.0);
    let [(win, agent, reply), (loss, _, err)] = results;
    assert_eq!((win, loss), (0, 6));
    assert_eq!(err["error"]["code"], "INVALID_TRANSITION");
    assert_eq!(reply["data"]["task_state"], "DELIVERED");
    let n = lab.count("SELECT count(*) FROM events");
    assert_eq!(lab.json(Some(&url), &args(agent), 0), reply);
    assert_eq!(lab.count("SELECT count(*) FROM events"), n);
    assert_eq!(
        lab.count("SELECT count(*) FROM events WHERE type='grant.issued'"),
        1
    );
    assert_eq!(lab.ok("task show TASK-001")["grant"]["approved_by"], agent);
}

#[test]
fn proof_in_cli_and_mcp() {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", 1);
    lab.submit(1);
    for ac in ["AC-001", "AC-002"] {
        lab.ok(&format!(
            "attest TASK-001 --criterion {ac} --artifact-hash {H1} --status PASS --light check.log"
        ));
    }
    assert!(
        lab.run(None, "task list", 0)
            .contains("TASK-001 DELIVERED Work1")
    );
    let show = lab.run(None, "task show TASK-001", 0);
    assert!(
        show.contains("AC-001 PASSED")
            && show.contains("tester")
            && show.contains("the same name did the work"),
        "{show}"
    );
    assert!(lab.run(None, "spec list", 0).contains("1 of 1 proven"));
    assert!(
        lab.run(None, "spec show SPEC-001", 0)
            .contains("AC-002 proven")
    );
    let mut m = Mcp::start(&lab);
    assert_eq!(
        m.tool("spec_get", json!({"spec_key":"SPEC-001"})),
        lab.ok("spec show SPEC-001")
    );
    assert_eq!(
        m.tool("task_get", json!({"task_key":"TASK-001"})),
        lab.ok("task show TASK-001")
    );
    lab.ok("spec draft-rev SPEC-001 --content new");
    assert_eq!(
        m.tool(
            "spec_draft",
            json!({"spec_key":"SPEC-001","content":"newer"})
        )["rev"],
        3
    );
    lab.ok("spec propose SPEC-001 --rev 3");
    let attention = lab.ok("attention list");
    assert_eq!(attention["plans"][0]["rev"], 3);
    assert_eq!(m.tool("attention_list", json!({})), attention);
    let (_daemon, url) = lab.serve();
    for server in [None, Some(url.as_str())] {
        assert!(
            lab.run(server, "spec approve SPEC-001 --rev 2 --confirm", 6)
                .contains("revision 3")
        );
    }
}

#[test]
fn ac_099_to_103_plan_decisions() {
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    lab.ok("spec draft-rev SPEC-001 --content next");
    let (_daemon, url) = lab.serve();
    let mut m = Mcp::start(&lab);
    let propose = "spec propose SPEC-001 --rev 2";
    let decide = "spec revise SPEC-001 --rev 2 --comment clarify";
    let plan = || lab.ok("spec show SPEC-001");
    let waiting = || lab.ok("attention list")["plans"].clone();
    lab.ok(propose);
    assert_eq!(waiting()[0]["rev"], 2);
    assert_eq!(plan()["revisions"][1]["proposal"]["state"], "PROPOSED");
    lab.json(None, propose, 6);
    lab.json(None, decide, 4);
    lab.json(None, "spec reject SPEC-001 --rev 2 --confirm", 2);
    lab.json(Some(&url), &format!("{decide} --confirm"), 0);
    assert_eq!(plan()["proposal"]["words"], "clarify");
    assert_eq!(plan()["proposal"]["state"], "CHANGES");
    assert_eq!(waiting(), json!([]));
    lab.json(None, &format!("{decide} --confirm"), 6);
    let target = json!({"spec_key":"SPEC-001","rev":2});
    m.tool("spec_propose", target.clone());
    lab.ok("req add SPEC-001 --rev 2 --title tax --body tax");
    assert_eq!(plan()["proposal"]["state"], "WRITING");
    assert_eq!(waiting(), json!([]));
    lab.json(None, propose, 2);
    lab.ok("ac add REQ-003 --description tax");
    lab.json(Some(&url), propose, 0);
    lab.ok("ac add REQ-003 --description total");
    assert_eq!(waiting(), json!([]));
    lab.ok(propose);
    m.tool(
        "spec_decide",
        json!({"spec_key":"SPEC-001","rev":2,"decision":"REJECT","comment":"stop","confirm":true}),
    );
    assert_eq!(plan()["proposal"]["state"], "REJECTED");
    assert_eq!(plan()["proposal"]["words"], "stop");
    assert_eq!(plan()["revisions"][0]["status"], "APPROVED");
    assert_eq!(lab.ok("task show TASK-001")["state"], "OPEN");
    for cmd in [
        propose,
        "spec approve SPEC-001 --rev 2 --confirm",
        "ac add REQ-003 --description more",
        "task create --spec SPEC-001 --rev 2 --title Bad --criteria AC-003",
    ] {
        lab.json(None, cmd, 6);
    }
    lab.ok("spec draft-rev SPEC-001 --content better");
    lab.ok("spec propose SPEC-001 --rev 3");
    lab.ok("spec draft-rev SPEC-001 --content changed");
    assert_eq!(waiting(), json!([]));
    assert_eq!(plan()["proposal"]["state"], "WRITING");
    lab.ok("spec propose SPEC-001 --rev 4");
    lab.ok("spec approve SPEC-001 --rev 4 --confirm --note agreed");
    assert_eq!(plan()["proposal"], Value::Null);
    for (kind, word) in [
        ("spec.revision_requested", "clarify"),
        ("spec.rejected", "stop"),
        ("spec.approved", "agreed"),
    ] {
        assert_eq!(
            lab.count(&format!(
                "SELECT count(*) FROM events WHERE type='{kind}' AND payload->>'comment'='{word}'"
            )),
            1
        );
    }
}

#[test]
fn ac_104_to_108_questions_hold_proof() {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", 1);
    let (_daemon, url) = lab.serve();
    let mut m = Mcp::start(&lab);
    let ask = "task ask TASK-001 --question Which";
    let answer = "task answer TASK-001 --answer Both";
    lab.ok(ask);
    lab.json(None, ask, 6);
    lab.json(None, answer, 4);
    assert_eq!(
        m.tool("attention_list", json!({}))["questions"][0]["text"],
        "Which"
    );
    lab.json(Some(&url), &format!("{answer} --confirm"), 0);
    m.tool(
        "task_ask",
        json!({"task_key":"TASK-001","question":"Sure?"}),
    );
    lab.submit(1);
    for backend in [None, Some(url.as_str())] {
        assert!(
            lab.run(backend, "task accept TASK-001 --comment fine --confirm", 6)
                .contains("question")
        );
    }
    for ac in ["AC-001", "AC-002"] {
        assert_eq!(
            lab.ok(&format!(
                "attest TASK-001 --criterion {ac} --artifact-hash {H1} --status PASS --light check.log"
            ))["task_state"],
            "OPEN"
        );
    }
    let proven = || lab.count("SELECT count(*) FROM events WHERE type='spec.proven'");
    assert_eq!(proven(), 0);
    m.tool(
        "task_answer",
        json!({"task_key":"TASK-001","answer":"Yes","confirm":true}),
    );
    let task = lab.ok("task show TASK-001");
    assert_eq!(task["state"], "DELIVERED");
    assert_eq!(task["questions"][0]["answer"], "Both");
    assert_eq!(task["questions"][1]["answer"], "Yes");
    assert_eq!(m.tool("task_get", json!({"task_key":"TASK-001"})), task);
    assert!(lab.run(None, "task show TASK-001", 0).contains("Yes"));
    assert_eq!(proven(), 1);
    lab.json(None, ask, 6);
    lab.ok("spec draft-rev SPEC-001 --content more");
    lab.ok("spec approve SPEC-001 --rev 2 --confirm");
    assert_eq!(proven(), 2);
    lab.ok("task create --spec SPEC-001 --rev 2 --title Repeat --criteria AC-003");
    lab.json(Some(&url), "task ask TASK-002 --question More", 0);
    lab.ok("task cancel TASK-002 --reason done --confirm");
    assert_eq!(proven(), 2);
    assert_eq!(lab.ok("attention list")["questions"], json!([]));
    for (kind, word) in [
        ("task.asked", "Which"),
        ("task.answered", "Yes"),
        ("task.canceled", "done"),
    ] {
        assert_eq!(
            lab.count(&format!(
                "SELECT count(*) FROM events WHERE type='{kind}' AND payload->>'comment'='{word}'"
            )),
            1
        );
    }
}

#[test]
fn ac_108_old_task_proves_current_revision_atomically() {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", 1);
    lab.ok("spec draft-rev SPEC-001 --content refunds");
    lab.ok("spec approve SPEC-001 --rev 2 --confirm");
    lab.submit(1);
    let attest = |ac: &str| {
        format!(
            "attest TASK-001 --criterion {ac} --artifact-hash {H1} --status PASS --light check.log"
        )
    };
    lab.ok(&attest("AC-001"));
    lab.ok("task ask TASK-001 --question Ready");
    lab.ok(&attest("AC-002"));
    let answer = "task answer TASK-001 --answer Yes --confirm";
    lab.conn().execute_batch("CREATE TRIGGER fail_proven BEFORE INSERT ON events WHEN NEW.type='spec.proven' BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    lab.json(None, answer, 1);
    assert_eq!(lab.count("SELECT count(*) FROM events WHERE type IN ('task.answered','grant.issued','task.delivered','spec.proven')"),0);
    assert_eq!(lab.count("SELECT count(*) FROM delivery_grants"), 0);
    assert_eq!(
        lab.ok("task show TASK-001")["questions"][0]["answer"],
        Value::Null
    );
    lab.conn()
        .execute_batch("DROP TRIGGER fail_proven")
        .unwrap();
    lab.ok(answer);
    assert_eq!(
        lab.count("SELECT count(*) FROM events WHERE type='spec.proven' AND payload->>'rev'=2"),
        1
    );
    assert_eq!(
        lab.count("SELECT count(*) FROM events WHERE type='spec.proven'"),
        1
    );
}

#[test]
fn ac_108_canceling_overlapping_work_reveals_proof_once() {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", 2);
    lab.submit(1);
    for ac in ["AC-001", "AC-002"] {
        lab.ok(&format!(
            "attest TASK-001 --criterion {ac} --artifact-hash {H1} --status PASS --light check.log"
        ));
    }
    let proven = || lab.count("SELECT count(*) FROM events WHERE type='spec.proven'");
    assert_eq!(proven(), 0);
    lab.ok("task cancel TASK-002 --reason duplicate --confirm");
    assert_eq!(proven(), 1);
    lab.ok("task create --spec SPEC-001 --rev 1 --title Check --criteria AC-001");
    lab.ok("task cancel TASK-003 --reason duplicate --confirm");
    assert_eq!(proven(), 1);
}

#[test]
fn ac_108_human_approval_and_rejection_of_duplicate_work() {
    for overlap in [false, true] {
        let lab = Lab::new();
        lab.ok("spec create --title Billing --content refunds");
        for (n, kind) in [(1, "PROOF"), (2, "HUMAN")] {
            lab.ok(&format!(
                "req add SPEC-001 --rev 1 --title R{n} --body B{n}"
            ));
            lab.ok(&format!(
                "ac add REQ-{n:03} --kind {kind} --description check"
            ));
        }
        lab.ok("spec approve SPEC-001 --rev 1 --confirm");
        lab.ok("task create --spec SPEC-001 --rev 1 --title First --criteria AC-001");
        lab.finish_task(1);
        let proven = || lab.count("SELECT count(*) FROM events WHERE type='spec.proven'");
        assert_eq!(proven(), 0);
        for i in 2..=if overlap { 3 } else { 2 } {
            lab.ok("task create --spec SPEC-001 --rev 1 --title Review --criteria AC-002");
            lab.submit(i);
        }
        lab.ok("attention resolve ATN-001 --decision APPROVE --comment checked --confirm");
        if overlap {
            assert_eq!(proven(), 0);
            lab.ok("attention resolve ATN-002 --decision REJECT --comment duplicate --confirm");
            assert_eq!(lab.count("SELECT count(*) FROM events WHERE type IN ('attention.resolved','task.rejected') AND payload->>'comment'='duplicate'"),2);
        }
        assert_eq!(proven(), 1);
    }
}

fn awaiting_approval() -> (Lab, String) {
    let lab = Lab::new();
    lab.ok("spec create --title Billing --content refunds");
    lab.ok("req add SPEC-001 --rev 1 --title Refund --body refund");
    for kind in ["PROOF", "HUMAN"] {
        lab.ok(&format!("ac add REQ-001 --kind {kind} --description check"));
    }
    lab.ok("spec approve SPEC-001 --rev 1 --confirm");
    lab.ok("task create --spec SPEC-001 --rev 1 --title Work --criteria AC-001,AC-002");
    lab.submit(1);
    let attest = format!(
        "attest TASK-001 --criterion AC-001 --artifact-hash {H1} --status PASS --light check.log"
    );
    lab.ok(&attest);
    (lab, attest)
}

#[test]
fn ac_065_approval_message() {
    let (lab, _) = awaiting_approval();
    let (_server, url) = lab.serve();
    for mode in [None, Some(url.as_str())] {
        let message = lab.run(mode, "task accept TASK-001 --comment done --confirm", 6);
        assert!(
            message.contains("Only approval is missing. Approve it instead."),
            "{message}"
        );
    }
}

#[test]
fn ac_064_sent_back_checks() {
    let (lab, attest) = awaiting_approval();
    let (_server, url) = lab.serve();
    lab.ok("attention resolve ATN-001 --decision REQUEST_REVISION --comment redo --confirm");
    let mut mcp = Mcp::start(&lab);
    for resubmit in [false, true] {
        if resubmit {
            lab.submit(1);
        }
        assert!(
            lab.run(None, "task show TASK-001", 0)
                .contains("AC-001 MISSING")
        );
        for task in [
            lab.json(Some(&url), "task show TASK-001", 0)["data"].take(),
            mcp.tool("task_get", json!({"task_key":"TASK-001"})),
        ] {
            assert_eq!(task["checks"][0]["status"], "MISSING");
            assert_eq!(task["checks"][0]["result"], Value::Null);
        }
        assert_eq!(
            lab.ok("attest list TASK-001 --include-voided")["attestations"][0]["status"],
            "PASS"
        );
    }
    lab.ok(&attest);
    assert_eq!(
        lab.ok("task show TASK-001")["checks"][0]["status"],
        "PASSED"
    );
}

#[test]
fn ac_129_131_133_139_light_round_trips_from_files_and_pipes() {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", 1);
    lab.submit(1);
    let (_daemon, url) = lab.serve();
    let text = "Résultat\r\n\x1b[2J\t  ".as_bytes();
    let png = include_bytes!("../../../docs/images/link.png").as_slice();
    let attest = format!("attest TASK-001 --criterion AC-001 --artifact-hash {H1} --status PASS");
    let mut n = 0;
    for server in [None, Some(url.as_str())] {
        assert!(lab.run(server, &attest, 2).contains("light"));
        for blank in ["", "  \t\n"] {
            std::fs::write(lab.dir.path().join("empty"), blank).unwrap();
            assert!(
                lab.run(server, &format!("{attest} --light empty"), 2)
                    .contains("light")
            );
        }
        for bytes in [text, png] {
            for path in ["wrong.extension", "-"] {
                n += 1;
                let mut cmd = lab.cmd(server);
                cmd.args(attest.split_ascii_whitespace())
                    .args(["--light", path])
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                if path == "-" {
                    cmd.stdin(Stdio::piped());
                } else {
                    std::fs::write(lab.dir.path().join(path), bytes).unwrap();
                }
                let mut child = cmd.spawn().unwrap();
                if path == "-" {
                    child.stdin.take().unwrap().write_all(bytes).unwrap();
                }
                let out = child.wait_with_output().unwrap();
                assert!(out.status.success(), "{out:?}");
                let read = format!("light ATT-{n:03}");
                let output = lab
                    .cmd(server)
                    .args(read.split_ascii_whitespace())
                    .output()
                    .unwrap();
                if bytes == text {
                    assert_eq!(output.stdout, text);
                } else {
                    assert_eq!(output.status.code(), Some(2));
                    assert!(output.stdout.is_empty());
                }
                let save = format!("{read} --out copy-{n}");
                lab.run(server, &save, 0);
                lab.run(server, &save, 2);
                assert_eq!(
                    std::fs::read(lab.dir.path().join(format!("copy-{n}"))).unwrap(),
                    bytes
                );
            }
        }
    }
    lab.submit(1);
    assert_eq!(
        lab.cmd(None)
            .args(["light", "ATT-001"])
            .output()
            .unwrap()
            .stdout,
        text
    );
    assert_eq!(lab.count("SELECT count(*) FROM result_light"), 8);
    let mut mcp = Mcp::start(&lab);
    assert_eq!(
        mcp.tool("light_get", json!({"att_key":"ATT-003"})),
        json!({"kind":"image/png","size_bytes":png.len()})
    );
    assert_eq!(
        mcp.tool("light_get", json!({"att_key":"ATT-001"}))["text"]
            .as_str()
            .unwrap()
            .as_bytes(),
        text
    );
    assert_eq!(
        lab.ok("task show TASK-001")["checks"][0]["status"],
        "MISSING"
    );
}

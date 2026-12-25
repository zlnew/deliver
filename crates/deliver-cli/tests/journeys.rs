//! TASK-032: real process boundaries, private SQLite files and loopback only.
use deliver_store::Store;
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
        let db = dir.path().join("test.db");
        let lab = Self { dir, db };
        lab.ok("project create billing --name Billing");
        lab
    }
    fn cmd(&self, server: Option<&str>) -> Command {
        assert_eq!(self.db.parent(), Some(self.dir.path()));
        let mut c = Command::new(env!("CARGO_BIN_EXE_deliver"));
        c.current_dir(self.dir.path())
            .env_clear()
            .env("DELIVER_PROJECT", "billing")
            .env("DELIVER_ACTOR", "tester");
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
        for kind in ["SPEC", "DETERMINISTIC"] {
            self.ok(&format!("ac add REQ-001 --kind {kind} --description check"));
        }
        self.ok("spec approve SPEC-001 --rev 1 --confirm");
        for i in 1..=n {
            self.ok(&format!("task create --spec SPEC-001 --rev 1 --title Work{i} --risk low --criteria {criteria}"));
            self.ok(&format!("task ready TASK-{i:03}"));
            self.ok(&format!("dispatch TASK-{i:03}"));
        }
    }
    fn submit(&self, i: u8) {
        self.ok(&format!("task claim TASK-{i:03}"));
        self.ok(&format!(
            "task submit TASK-{i:03} --artifact-uri urn:test --artifact-hash {H1}"
        ));
    }
    fn deliver(&self, i: u8) {
        self.submit(i);
        assert_eq!(
            self.ok(&format!(
                "attest TASK-{i:03} --criterion AC-001 --artifact-hash {H1} --status PASS"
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
        lab.deliver(i);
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
    fn conn(&self) -> deliver_store::db::Connection {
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
        format!("attest TASK-001 --criterion {ac} --artifact-hash {hash} --status {status}")
    };
    lab.ok(&receipt("AC-001", H1, "PASS"));
    assert_eq!(
        lab.ok(&receipt("AC-002", H1, "FAIL"))["task_state"],
        "NEEDS_ATTENTION"
    );
    lab.ok("attention resolve ATN-001 --decision REQUEST_REVISION --comment fix --confirm");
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
    assert_eq!(
        lab.ok(&receipt("AC-001", H2, "PASS"))["missing_gates"],
        json!(["AC-002"])
    );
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
    lab.deliver(1);
    lab.ok("task create --spec SPEC-001 --rev 1 --title Later --risk low --criteria AC-001,AC-002");
    lab.ok("task ready TASK-002");
    lab.ok("dispatch TASK-002");
    lab.submit(2);
    lab.ok(&format!(
        "attest TASK-002 --criterion AC-001 --artifact-hash {H1} --status PASS"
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
    assert_eq!(task["state"], "DRAFT");
    assert_eq!(task["rev"], 2);
    assert_eq!(task["spec_drift_flag"], false);
    for field in [
        "claimed_by",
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

#[test]
fn ac_dlv_001_008_020_race_and_replay() {
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    lab.ok("project create other --name Other");
    let (_server, url) = lab.serve();
    for cmd in ["task show TASK-001", "task claim TASK-001"] {
        assert_eq!(
            lab.json(Some(&url), &format!("--project other {cmd}"), 5)["error"]["code"],
            "NOT_FOUND"
        );
    }
    let args =
        |agent| format!("task claim TASK-001 --agent {agent} --idempotency-key race-{agent}");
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
    assert_eq!(err["error"]["code"], "CONFLICT");
    assert_eq!(reply["data"]["state"], "IN_PROGRESS");
    let n = lab.count("SELECT count(*) FROM events");
    assert_eq!(lab.json(Some(&url), &args(agent), 0), reply);
    assert_eq!(lab.count("SELECT count(*) FROM events"), n);
    assert_eq!(
        lab.count("SELECT count(*) FROM events WHERE type='task.claimed'"),
        1
    );
    assert_eq!(lab.ok("task show TASK-001")["claimed_by"], agent);
}

#[test]
fn ac_dlv_014_020_021_crash_reopen() {
    use std::net::TcpStream;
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
    // Hold SQLite's writer lock through SIGKILL. Expect: 100-continue
    // distinguishes an accepted request from an unstarted client.
    let (daemon, url) = lab.serve();
    let lock = lab.conn();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let addr = url.strip_prefix("http://").unwrap();
    let mut stream = TcpStream::connect_timeout(&addr.parse().unwrap(), LIMIT).unwrap();
    stream.set_read_timeout(Some(LIMIT)).unwrap();
    stream.set_write_timeout(Some(LIMIT)).unwrap();
    let body = json!({"ac_key":"AC-001","artifact_hash":H1,"status":"PASS"}).to_string();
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
    drop(daemon);
    drop(lock);
    check(0);
    assert_eq!(lab.count("SELECT count(*) FROM events"), n);
    let args = format!(
        "attest TASK-001 --criterion AC-001 --artifact-hash {H1} --status PASS --idempotency-key crash-proof"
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
    use deliver_core::types::ActorSource;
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
        deliver_store::Audit {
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
    lab.ok(&format!(
        "ref add --title Policy --version v1 --sha256 {H2} --text Refunds"
    ));
    let mut m = Mcp::start(&lab);
    let resource = m.rpc(
        "resources/read",
        json!({"uri":"deliver://billing/refs/REF-001"}),
    );
    let text = resource["contents"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("# Policy\n") && text.ends_with("\n\nRefunds"));
    assert!(text.contains(H2));
    m.tool("spec_draft", json!({"title":"Billing","content":"Refund"}));
    m.tool("req_upsert",json!({"spec_key":"SPEC-001","rev":1,"title":"Refund","body":"Refunds","ref_keys":["REF-001"]}));
    m.tool(
        "criteria_set",
        json!({"req_key":"REQ-001","mode":"append","criteria":[
 {"kind":"SPEC","description":"Matches policy"},
 {"kind":"DETERMINISTIC","description":"Tests pass"},
 {"kind":"EVAL","description":"Quality","threshold":0.90,"borderline_min":0.85}]}),
    );
    lab.ok("spec approve SPEC-001 --rev 1 --confirm");
    m.tool(
        "task_plan",
        json!({"spec_key":"SPEC-001","rev":1,"tasks":[
 {"title":"Refund","risk":"low","ac_keys":["AC-001","AC-002","AC-003"]},
 {"title":"Credit","risk":"low","ac_keys":["AC-001"]},
 {"title":"Notify","risk":"low","ac_keys":["AC-002"]}]}),
    );
    let (daemon, url) = lab.serve();
    for i in 1..=3 {
        lab.json(Some(&url), &format!("task ready TASK-{i:03}"), 0);
    }
    lab.json(Some(&url), "task dispatch TASK-001 TASK-002 TASK-003", 0);
    m.tool("task_claim", json!({"task_key":"TASK-001"}));
    m.tool(
        "task_submit_artifact",
        json!({"task_key":"TASK-001","artifact_uri":"urn:refund","artifact_hash":H1}),
    );
    for ac in ["AC-001", "AC-002"] {
        let v = lab.json(
            Some(&url),
            &format!("attest TASK-001 --criterion {ac} --artifact-hash {H1} --status PASS"),
            0,
        );
        assert_eq!(v["data"]["task_state"], "EVALUATING");
    }
    drop(daemon);
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    lab.hook(&format!("https://127.0.0.1:{port}/hook"));
    let last=m.tool("attest_submit",json!({"task_key":"TASK-001","ac_key":"AC-003","artifact_hash":H1,"status":"PASS","score":0.94}));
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
    use deliver_server::webhooks::{WebhookConfig, WebhookMode, WebhookWorker};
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
    use deliver_core::types::ActorSource;
    use deliver_store::Audit;
    let lab = Lab::new();
    lab.setup("AC-001", 1);
    for path in ["one", "two"] {
        lab.hook(&format!("https://127.0.0.1/{path}"));
    }
    lab.deliver(1);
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
    lab.ok("task claim TASK-001");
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
                json!({"field":"artifact_text","expected":H1,"received":deliver_core::canonical::sha256_hex(text.as_bytes()).to_string()})
            );
            assert_eq!(mismatch["error"]["code"], "ARTIFACT_HASH_MISMATCH");
            let hash = deliver_core::canonical::sha256_hex(text.as_bytes()).to_string();
            submit(&hash, "copy.txt", 0);
            assert_eq!(
                lab.json(mode, "task show TASK-001", 0)["data"]["file"]["size_bytes"],
                text.len()
            );
        }
    }
}

fn flow_lab(n: usize) -> Lab {
    let lab = Lab::new();
    lab.setup("AC-001,AC-002", n);
    let flow = json!({"start":"work","steps":{
    "work":{"do":"Build","minutes":2,"makes":"artifact","next":{"ok":"check"}},
    "check":{"run":"test","minutes":2,"proves":["DETERMINISTIC"],"good":"ok","next":{"ok":"review","bad":"work"}},
    "review":{"do":"Review","not":["work"],"minutes":2,"proves":["SPEC"],"good":"ok","next":{"ok":"decide","bad":"work"}}
    }});
    std::fs::write(lab.dir.path().join("flow.json"), flow.to_string()).unwrap();
    lab.ok("flow set --file flow.json");
    lab
}
fn rest_step(url: &str, actor: &str, path: &str, body: Value) -> Value {
    use std::io::Read;
    let addr = url.trim_start_matches("http://");
    let mut stream = std::net::TcpStream::connect(addr).unwrap();
    stream.set_read_timeout(Some(LIMIT)).unwrap();
    let body = body.to_string();
    write!(stream,"POST /api/v1/projects/billing/{path} HTTP/1.1\r\nHost: {addr}\r\nX-Deliver-Actor: {actor}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).unwrap();
    let v: Value = serde_json::from_str(raw.split_once("\r\n\r\n").unwrap().1).unwrap();
    assert_eq!(v["ok"], true, "{v}");
    v["data"].clone()
}
#[test]
fn mixed_step_race() {
    for count in [4, 12] {
        let lab = flow_lab(count);
        let (_server, url) = lab.serve();
        let barrier = std::sync::Barrier::new(10);
        let results = thread::scope(|scope| {
            let calls: Vec<_> = (0..10)
                .map(|i| {
                    let (lab, url, barrier) = (&lab, url.as_str(), &barrier);
                    scope.spawn(move || {
                        let actor = format!("agent{i}");
                        let mut peer = (i % 4 == 3).then(|| Mcp::start(lab));
                        barrier.wait();
                        match i % 4 {
                            0 | 1 => lab.json(
                                (i % 4 == 1).then_some(url),
                                &format!("next --actor {actor}"),
                                0,
                            )["data"]
                                .clone(),
                            2 => rest_step(url, &actor, "next", json!({})),
                            _ => peer
                                .as_mut()
                                .unwrap()
                                .tool("step_next", json!({"actor":actor})),
                        }
                    })
                })
                .collect();
            calls
                .into_iter()
                .map(|c| c.join().unwrap())
                .collect::<Vec<_>>()
        });
        let mut seen = std::collections::HashSet::new();
        for v in results {
            if let Some(key) = v["task_key"].as_str() {
                assert_eq!(v["step"], "work");
                assert!(seen.insert(key.to_owned()));
            } else {
                assert!(v["waiting"].is_array());
            }
        }
        assert_eq!(seen.len(), count.min(10));
    }
}
#[test]
fn step_journeys() {
    for (door, flagged) in (0..4).flat_map(|door| [(door, false), (door, true)]) {
        let lab = flow_lab(1);
        if flagged {
            let path = lab.dir.path().join("flow.json");
            let mut f: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            f["flags"] = json!({"db":{"means":"Adds a table","ask":true},"cost":{"means":"Costs money","ask":true}});
            f["steps"]["check"]["flags"] = json!(true);
            std::fs::write(path, f.to_string()).unwrap();
            lab.ok("flow set --file flow.json");
        }
        let (_server, url) = lab.serve();
        let mut peer = Mcp::start(&lab);
        for (index, (step, answer)) in [
            ("work", "ok"),
            ("check", "bad"),
            ("work", "ok"),
            ("check", "ok"),
            ("review", "ok"),
        ]
        .into_iter()
        .enumerate()
        {
            let actor = if step == "review" {
                "reviewer"
            } else {
                "builder"
            };
            let mut call = |name: &str, args: String, mut body: Value| {
                let mut path = name.to_owned();
                if name != "next" {
                    path = format!("tasks/TASK-001/{name}");
                }
                match door {
                    0 | 1 => lab.json(
                        (door == 1).then_some(&url),
                        &format!("--actor {actor} {name} {args}"),
                        0,
                    )["data"]
                        .clone(),
                    2 => rest_step(&url, actor, &path, body),
                    _ => {
                        body["actor"] = json!(actor);
                        if name != "next" {
                            body["task_key"] = json!("TASK-001");
                        }
                        if let Some(a) = body.as_object_mut().unwrap().remove("artifact") {
                            body.as_object_mut()
                                .unwrap()
                                .extend(a.as_object().unwrap().clone());
                        }
                        peer.tool(&format!("step_{name}"), body)
                    }
                }
            };
            let t = call("next", "--can test".into(), json!({"can":["test"]}));
            assert_eq!(t["step"], step, "{t}");
            let take = t["take"].as_str().unwrap();
            call(
                "beat",
                format!("TASK-001 --take {take} --says busy"),
                json!({"take":take,"says":"busy"}),
            );
            let shown = lab.ok("task show TASK-001");
            assert_eq!(shown["holder"]["progress"], "busy");
            assert_eq!(shown["flow_version"], if flagged { 2 } else { 1 });
            assert_eq!(shown["steps"].as_array().unwrap().len(), index);
            assert!(!shown.to_string().contains(take));
            let mut args = format!("TASK-001 {answer} --take {take} --note details");
            let mut body = json!({"take":take,"answer":answer,"note":"details"});
            if step == "work" {
                let hash = if index == 0 { H1 } else { H2 };
                args += &format!(" --artifact-uri urn:test --artifact-hash {hash}");
                body["artifact"] = json!({"artifact_uri":"urn:test","artifact_hash":hash});
            }
            if flagged && step == "check" {
                let err = lab.json(
                    (door == 1).then_some(&url),
                    &format!("--actor {actor} done {args}"),
                    2,
                );
                assert_eq!(err["error"]["details"]["field"], "flags");
                if answer == "bad" {
                    args += " --no-flags";
                    body["flags"] = json!([]);
                } else {
                    args += " --flag db=orders --flag cost=fees --flag db=users";
                    body["flags"] = json!([{"name":"db","because":["orders","users"]},{"name":"cost","because":["fees"]}]);
                }
            }
            let result = call("done", args, body);
            assert!(result.get("task_state").is_none());
            if flagged && step == "review" {
                assert!(lab.run(None, "task show TASK-001", 0).contains("orders"));
                assert_eq!(shown["flags"], t["flags"]);
                assert_eq!(t["flags"][0]["because"], json!(["orders", "users"]));
                assert_eq!(result["state"], "NEEDS_ATTENTION");
                assert_eq!(result["reasons"][0]["flag"], "db");
                assert_eq!(result["reasons"][1]["flag"], "cost");
                lab.ok("attention resolve ATN-001 --decision APPROVE --confirm");
                assert_eq!(lab.ok("grant show GRT-001")["mode"], "HUMAN_APPROVED");
                assert_eq!(
                    lab.ok("attention show ATN-001")["reasons"],
                    result["reasons"]
                );
            } else if step == "review" {
                assert_eq!(result["state"], "DELIVERED", "{result}");
            }
        }
    }
}

#[test]
fn next_requires_a_name_and_bounded_wait() {
    let lab = Lab::new();
    let out = lab
        .cmd(None)
        .env_remove("DELIVER_ACTOR")
        .env("USER", "fallback")
        .args(["next", "--json"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    for args in [
        "done TASK-001 ok --take t --flag db=x --no-flags",
        "next --wait 241",
        "next --wait 0 --idempotency-key once",
        "--idempotency-key once next --wait 1",
    ] {
        assert_eq!(lab.json(None, args, 2)["error"]["code"], "VALIDATION_ERROR");
    }
    assert_eq!(
        lab.ok("next --wait 0 --can test --can check"),
        json!({"task_key":null,"waiting":[]})
    );
}

//! AC-DLV-020: durable SSE replay/tail over the persisted event log.
#[allow(dead_code)]
#[path = "support/serve.rs"]
mod support;

use deliver_server::{SseConfig, UiMode};
use deliver_store::Store;
use serde_json::{Value, json};
use std::{collections::VecDeque, sync::Arc, time::Duration};
use support::*;
use tokio::time::{sleep, timeout};

const HASH_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

#[derive(Debug, Clone)]
struct Frame {
    id: Option<String>,
    event: Option<String>,
    data: String,
    comment: Option<String>,
}

struct SseReader {
    resp: reqwest::Response,
    buf: String,
    pending: VecDeque<Frame>,
}

impl SseReader {
    fn parse(block: &str) -> Frame {
        let mut frame = Frame {
            id: None,
            event: None,
            data: String::new(),
            comment: None,
        };
        for line in block.lines() {
            if let Some(text) = line.strip_prefix(':') {
                frame.comment = Some(text.trim().to_owned());
            } else if let Some(v) = line.strip_prefix("id:") {
                frame.id = Some(v.trim().to_owned());
            } else if let Some(v) = line.strip_prefix("event:") {
                frame.event = Some(v.trim().to_owned());
            } else if let Some(v) = line.strip_prefix("data:") {
                if !frame.data.is_empty() {
                    frame.data.push('\n');
                }
                frame.data.push_str(v.trim());
            }
        }
        frame
    }

    fn drain_blocks(&mut self) {
        while let Some(pos) = self.buf.find("\n\n") {
            let block = self.buf[..pos].to_owned();
            self.buf.drain(..pos + 2);
            if !block.trim().is_empty() {
                let frame = Self::parse(&block);
                self.pending.push_back(frame);
            }
        }
    }

    async fn next_frame(&mut self) -> Option<Frame> {
        loop {
            self.drain_blocks();
            if let Some(frame) = self.pending.pop_front() {
                return Some(frame);
            }
            match self.resp.chunk().await {
                Ok(Some(bytes)) => {
                    self.buf.push_str(&String::from_utf8_lossy(&bytes));
                }
                Ok(None) | Err(_) => {
                    self.drain_blocks();
                    return self.pending.pop_front();
                }
            }
        }
    }

    async fn next_frame_within(&mut self, dur: Duration) -> Option<Frame> {
        timeout(dur, self.next_frame()).await.ok().flatten()
    }

    async fn take_events(&mut self, n: usize) -> Vec<Frame> {
        let mut out = Vec::new();
        let mut guard = 0;
        while out.len() < n {
            guard += 1;
            assert!(guard < 200, "too many non-event frames");
            let frame = self
                .next_frame_within(Duration::from_secs(10))
                .await
                .expect("timed out waiting for event frame");
            if frame.id.is_some() {
                out.push(frame);
            }
        }
        out
    }
}

async fn connect(client: &reqwest::Client, url: &str) -> SseReader {
    let resp = timeout(
        Duration::from_secs(10),
        client.get(url).bearer_auth(TOKEN).send(),
    )
    .await
    .expect("connect timeout")
    .unwrap();
    assert_eq!(resp.status().as_u16(), 200, "connect {url}");
    assert!(
        resp.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("text/event-stream"),
        "sse content-type for {url}: {:?}",
        resp.headers()
    );
    SseReader {
        resp,
        buf: String::new(),
        pending: VecDeque::new(),
    }
}

async fn connect_header(client: &reqwest::Client, url: &str, last_id: &str) -> SseReader {
    let resp = timeout(
        Duration::from_secs(10),
        client
            .get(url)
            .bearer_auth(TOKEN)
            .header("Last-Event-ID", last_id)
            .send(),
    )
    .await
    .expect("connect timeout")
    .unwrap();
    assert_eq!(resp.status().as_u16(), 200, "connect {url}");
    SseReader {
        resp,
        buf: String::new(),
        pending: VecDeque::new(),
    }
}

async fn historical(client: &reqwest::Client, base: &str, slug: &str) -> Vec<Value> {
    let res = client
        .get(format!("{base}/api/v1/projects/{slug}/events?limit=200"))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let body: Value = res.json().await.unwrap();
    body["data"]["events"].as_array().unwrap().clone()
}

fn ids(events: &[Value]) -> Vec<String> {
    events
        .iter()
        .map(|e| e["event_id"].as_str().unwrap().to_owned())
        .collect()
}

fn hash_n(n: u64) -> String {
    format!("{n:064x}")
}

fn inc_ulid(base: &str, add: u128) -> String {
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut value: u128 = 0;
    for b in base.bytes() {
        let digit = ALPHABET.iter().position(|c| *c == b).unwrap() as u128;
        value = (value << 5) | digit;
    }
    value += add;
    let mut out = vec![b'0'; 26];
    let mut v = value;
    for slot in out.iter_mut().rev() {
        *slot = ALPHABET[(v & 31) as usize];
        v >>= 5;
    }
    String::from_utf8(out).unwrap()
}

fn raw_conn(path: &std::path::Path) -> rusqlite::Connection {
    rusqlite::Connection::open(path).unwrap()
}

fn project_id(conn: &rusqlite::Connection, slug: &str) -> String {
    conn.query_row("SELECT id FROM projects WHERE slug=?", [slug], |r| r.get(0))
        .unwrap()
}

fn max_event_id(conn: &rusqlite::Connection, pid: &str) -> String {
    conn.query_row(
        "SELECT max(id) FROM events WHERE project_id=?",
        [pid],
        |r| r.get(0),
    )
    .unwrap()
}

async fn post_empty(client: &reqwest::Client, url: &str) -> (u16, Value) {
    let res = client.post(url).bearer_auth(TOKEN).send().await.unwrap();
    let status = res.status().as_u16();
    (status, res.json().await.unwrap_or(Value::Null))
}

async fn deliver_fixtures(client: &reqwest::Client, base: &str) {
    let api = format!("{base}/api/v1/projects/demo");
    let (s, b) = post_json(
        client,
        &format!("{api}/specs"),
        json!({"title":"S","content":"body"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (s, b) = post_json(
        client,
        &format!("{api}/specs/SPEC-001/revisions/1/reqs"),
        json!({"title":"R","body":"do"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (s, _b) = post_json(
        client,
        &format!("{api}/reqs/REQ-001/criteria"),
        json!({"mode":"append","criteria":[
            {"kind":"SPEC","description":"spec gate"},
            {"kind":"DETERMINISTIC","description":"det gate"},
            {"kind":"HUMAN","description":"human gate"}]}),
    )
    .await;
    // PUT via post_json helper uses POST; criteria route is PUT-only, redo below if needed.
    if s != 200 {
        let res = client
            .put(format!("{api}/reqs/REQ-001/criteria"))
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body(
                json!({"mode":"append","criteria":[
                {"kind":"SPEC","description":"spec gate"},
                {"kind":"DETERMINISTIC","description":"det gate"},
                {"kind":"HUMAN","description":"human gate"}]})
                .to_string(),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 200);
    }
    let (s, b) = post_json(
        client,
        &format!("{api}/specs/SPEC-001/revisions/1/approve"),
        json!({"confirm":true}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (s, b) = post_json(
        client,
        &format!("{api}/tasks"),
        json!({"spec_key":"SPEC-001","rev":1,"tasks":[
            {"title":"Auto","risk":"low","ac_keys":["AC-001","AC-002"]},
            {"title":"Human","risk":"low","ac_keys":["AC-003"]}]}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    for task in ["TASK-001", "TASK-002"] {
        let (s, b) = post_empty(client, &format!("{api}/tasks/{task}/ready")).await;
        assert_eq!(s, 200, "{b}");
    }
    let (s, b) = post_json(
        client,
        &format!("{api}/tasks/dispatch"),
        json!({"task_keys":["TASK-001","TASK-002"]}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    for task in ["TASK-001", "TASK-002"] {
        let (s, b) = post_json(
            client,
            &format!("{api}/tasks/{task}/claim"),
            json!({"agent_name":"writer"}),
        )
        .await;
        assert_eq!(s, 200, "{b}");
    }
    // AUTO delivery for TASK-001.
    let (s, b) = post_json(
        client,
        &format!("{api}/tasks/TASK-001/artifact"),
        json!({"artifact_uri":"https://example.invalid/a","artifact_hash":HASH_A}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (s, b) = post_json(
        client,
        &format!("{api}/tasks/TASK-001/attestations"),
        json!({"ac_key":"AC-001","artifact_hash":HASH_A,"status":"PASS"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (s, b) = post_json(
        client,
        &format!("{api}/tasks/TASK-001/attestations"),
        json!({"ac_key":"AC-002","artifact_hash":HASH_A,"status":"PASS"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["data"]["task_state"], "DELIVERED", "{b}");
    // HUMAN_OVERRIDE delivery for TASK-002.
    let (s, b) = post_json(
        client,
        &format!("{api}/tasks/TASK-002/artifact"),
        json!({"artifact_uri":"https://example.invalid/b","artifact_hash":HASH_B}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    let (s, b) = post_json(client, &format!("{api}/tasks/TASK-002/evaluate"), json!({})).await;
    assert_eq!(s, 200, "{b}");
    let res = client
        .get(format!("{api}/attention?status=OPEN"))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let body: Value = res.json().await.unwrap();
    let atn = body["data"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["task_key"] == "TASK-002")
        .expect("attention for TASK-002")["attention_key"]
        .as_str()
        .unwrap()
        .to_owned();
    let (s, b) = post_json(
        client,
        &format!("{api}/attention/{atn}/resolve"),
        json!({"decision":"APPROVE","override":true,"comment":"human accepts","confirm":true}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["data"]["grant_mode"], "HUMAN_OVERRIDE", "{b}");
}

#[tokio::test(flavor = "current_thread")]
async fn ac_dlv_020_restart() {
    timeout(Duration::from_secs(60), scenario_main())
        .await
        .unwrap();
}

async fn scenario_main() {
    let (_dir, path, store) = temp_db();
    let mut launched = launch(store.clone()).await;
    let base = launched.base.clone();
    let client = http_client();
    let stream_client = streaming_client();

    for (slug, name) in [("demo", "Demo"), ("other", "Other")] {
        let (s, b) = post_json(
            &client,
            &format!("{base}/api/v1/projects"),
            json!({"slug":slug,"name":name}),
        )
        .await;
        assert_eq!(s, 200, "{b}");
    }
    // Second Store handle (direct writer) on the same file.
    let writer = Store::open(&path).unwrap();
    let (s, _) = post_json(
        &client,
        &format!("{base}/api/v1/projects"),
        json!({"slug":"demo","name":"Again"}),
    )
    .await;
    assert_eq!(s, 409);
    writer
        .add_ref(
            audit(),
            "demo",
            "Ref one",
            "v1",
            None,
            HASH_A,
            Some("excerpt"),
        )
        .unwrap();

    let hist = historical(&client, &base, "demo").await;
    let hist_ids = ids(&hist);
    assert!(hist_ids.len() >= 2, "hist {hist:?}");

    raw_conn(&path)
        .execute(
            "INSERT INTO projects VALUES('empty','empty','Empty',NULL,NULL,'x')",
            [],
        )
        .unwrap();
    for (slug, expected) in [("demo", hist_ids.last().unwrap().as_str()), ("empty", "")] {
        let mut now = connect(
            &stream_client,
            &format!("{base}/api/v1/events?project={slug}&since=now"),
        )
        .await;
        let start = now.next_frame_within(Duration::from_secs(2)).await.unwrap();
        assert_eq!(start.id.as_deref(), Some(expected));
        assert!(start.event.is_none() && start.data.is_empty() && start.comment.is_none());
    }
    // Replay from beginning (no cursor), identical to historical GET.
    let mut reader = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo"),
    )
    .await;
    let frames = reader.take_events(hist.len()).await;
    assert_eq!(
        frames
            .iter()
            .map(|f| f.id.clone().unwrap())
            .collect::<Vec<_>>(),
        hist_ids
    );
    for (frame, event) in frames.iter().zip(&hist) {
        assert_eq!(
            frame.event.as_deref(),
            Some(event["type"].as_str().unwrap())
        );
        let data: Value = serde_json::from_str(&frame.data).unwrap();
        assert_eq!(&data, event, "event json identical to historical");
    }

    // Tail: direct write via second Store appears without reconnect.
    writer
        .add_ref(
            audit(),
            "demo",
            "Ref two",
            "v1",
            None,
            HASH_B,
            Some("excerpt2"),
        )
        .unwrap();
    let tail = reader.take_events(1).await;
    assert_eq!(tail[0].event.as_deref(), Some("ref.added"));
    let tail_id = tail[0].id.clone().unwrap();
    drop(reader);

    // Errors BEFORE headers: status+JSON, not event-stream.
    let other_hist = historical(&client, &base, "other").await;
    let foreign = other_hist[0]["event_id"].as_str().unwrap().to_owned();
    let unknown_ulid = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    for (label, url, want) in [
        (
            "foreign",
            format!("{base}/api/v1/events?project=demo&since={foreign}"),
            400,
        ),
        (
            "unknown",
            format!("{base}/api/v1/events?project=demo&since={unknown_ulid}"),
            400,
        ),
        (
            "garbage",
            format!("{base}/api/v1/events?project=demo&since=not-a-ulid"),
            400,
        ),
        ("missing-project", format!("{base}/api/v1/events"), 400),
        (
            "unknown-project",
            format!("{base}/api/v1/events?project=nope"),
            404,
        ),
        ("bad-slug", format!("{base}/api/v1/events?project=Bad"), 400),
        (
            "unknown-param",
            format!("{base}/api/v1/events?project=demo&bogus=1"),
            400,
        ),
        (
            "dup-project",
            format!("{base}/api/v1/events?project=demo&project=demo"),
            400,
        ),
    ] {
        let res = timeout(
            Duration::from_secs(5),
            stream_client.get(&url).bearer_auth(TOKEN).send(),
        )
        .await
        .expect("timeout")
        .unwrap_or_else(|_| panic!("{label} request failed"));
        assert_eq!(res.status().as_u16(), want, "{label} {url}");
        let ctype = res.headers()["content-type"].to_str().unwrap().to_owned();
        assert!(ctype.starts_with("application/json"), "{label}: {ctype}");
        let body: Value = res.json().await.unwrap();
        assert_eq!(body["ok"], false, "{label}");
        let code = body["error"]["code"].as_str().unwrap();
        assert_eq!(
            code,
            if want == 400 {
                "VALIDATION_ERROR"
            } else {
                "NOT_FOUND"
            },
            "{label}"
        );
    }
    // Garbage Last-Event-ID still wins over a valid since.
    let res = stream_client
        .get(format!(
            "{base}/api/v1/events?project=demo&since={}",
            hist_ids[0]
        ))
        .bearer_auth(TOKEN)
        .header("Last-Event-ID", "garbage")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 400);

    // Last-Event-ID wins over since: since=hist0, header=hist1 -> next is hist2 (or tail).
    let mut r2 = connect_header(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo&since={}", hist_ids[0]),
        &hist_ids[1],
    )
    .await;
    let first = r2.take_events(1).await;
    assert_ne!(
        first[0].id.as_deref(),
        Some(hist_ids[1].as_str()),
        "cursor is exclusive"
    );
    assert_eq!(first[0].id.as_deref(), Some(tail_id.as_str()));
    drop(r2);

    // since only.
    let mut r3 = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo&since={}", hist_ids[0]),
    )
    .await;
    let first = r3.take_events(1).await;
    assert_eq!(first[0].id.as_deref(), Some(hist_ids[1].as_str()));
    drop(r3);

    // Heartbeat with injected 50 ms config: comment frame arrives while idle.
    let last_hist = historical(&client, &base, "demo").await;
    let last_id = last_hist.last().unwrap()["event_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut hb = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo&since={last_id}"),
    )
    .await;
    let mut saw_keepalive = false;
    for _ in 0..40 {
        let frame = hb
            .next_frame_within(Duration::from_secs(3))
            .await
            .expect("heartbeat frame");
        if frame.comment.as_deref() == Some("keepalive") {
            saw_keepalive = true;
            break;
        }
    }
    assert!(saw_keepalive, "keepalive comment not seen");
    drop(hb);

    // AUTO + HUMAN_OVERRIDE fixtures and override_reasons decoding.
    deliver_fixtures(&client, &base).await;
    let hist2 = historical(&client, &base, "demo").await;
    let by_type_mode = |mode: &str| {
        hist2
            .iter()
            .find(|e| e["type"] == "task.delivered" && e["payload"]["mode"] == mode)
            .unwrap_or_else(|| panic!("no task.delivered mode={mode} in {hist2:?}"))
            .clone()
    };
    let auto_ev = by_type_mode("AUTO");
    let human_ev = by_type_mode("HUMAN_OVERRIDE");
    assert_eq!(auto_ev["payload"]["override_reasons_json"], Value::Null);
    let reasons = &human_ev["payload"]["override_reasons_json"];
    assert!(reasons.is_array(), "human reasons decoded array: {reasons}");
    assert!(!reasons.as_array().unwrap().is_empty());
    assert!(
        reasons[0].is_object(),
        "reasons entries are objects: {reasons}"
    );
    for ev in [&auto_ev, &human_ev] {
        assert!(ev["payload"]["grant_key"].is_string(), "{ev}");
        assert!(ev["payload"]["artifact_hash"].is_string(), "{ev}");
        assert!(ev["payload"]["mode"].is_string(), "{ev}");
    }
    // SSE grant.issued frames match historical objects exactly.
    let mut rg = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo"),
    )
    .await;
    let grant_frames = rg.take_events(hist2.len()).await;
    for (frame, event) in grant_frames.iter().zip(&hist2) {
        let data: Value = serde_json::from_str(&frame.data).unwrap();
        assert_eq!(&data, event);
    }
    drop(rg);

    // Rollback: uncommitted row never appears; committed successor does.
    let hist3 = historical(&client, &base, "demo").await;
    let cursor = hist3.last().unwrap()["event_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut rb = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo&since={cursor}"),
    )
    .await;
    let conn = raw_conn(&path);
    let pid = project_id(&conn, "demo");
    let ghost_id = inc_ulid(&max_event_id(&conn, &pid), 1);
    conn.execute_batch("BEGIN IMMEDIATE").unwrap();
    conn.execute(
        "INSERT INTO events(id,project_id,type,entity_key,actor,source,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",
        rusqlite::params![ghost_id, pid, "ref.added", "REF-999", "local", "http", "{}", "2026-01-01T00:00:00.000Z"],
    ).unwrap();
    sleep(Duration::from_millis(600)).await;
    // Observation window: heartbeat comments may arrive, event frames must not.
    let mut leaked: Vec<String> = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(500);
    while tokio::time::Instant::now() < deadline {
        match rb.next_frame_within(Duration::from_millis(120)).await {
            Some(frame) => {
                if let Some(id) = frame.id {
                    leaked.push(id);
                }
            }
            None => break,
        }
    }
    assert!(
        !leaked.contains(&ghost_id),
        "uncommitted event leaked: {leaked:?}"
    );
    assert!(
        leaked.is_empty(),
        "events appeared from uncommitted tx: {leaked:?}"
    );
    conn.execute_batch("ROLLBACK").unwrap();
    sleep(Duration::from_millis(300)).await;
    writer
        .add_ref(
            audit(),
            "demo",
            "Ref three",
            "v1",
            None,
            &hash_n(3003),
            Some("third"),
        )
        .unwrap();
    let mut seen_ids = Vec::new();
    for _ in 0..100 {
        let frame = rb
            .next_frame_within(Duration::from_secs(5))
            .await
            .expect("post-rollback frame");
        if let Some(id) = frame.id {
            seen_ids.push(id);
            break;
        }
    }
    assert!(
        !seen_ids.contains(&ghost_id),
        "rolled-back id seen: {seen_ids:?}"
    );
    assert_eq!(seen_ids.len(), 1);
    drop(rb);
    drop(conn);

    // Reconnect loops: strictly increasing, no gaps/duplicates vs historical.
    let mut cursor = historical(&client, &base, "demo").await.last().unwrap()["event_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut gathered: Vec<String> = Vec::new();
    for round in 0..3 {
        writer
            .add_ref(
                audit(),
                "demo",
                &format!("Loop {round}"),
                "v1",
                None,
                &hash_n(4000 + round as u64),
                Some("loop"),
            )
            .unwrap();
        let mut rr = connect(
            &stream_client,
            &format!("{base}/api/v1/events?project=demo&since={cursor}"),
        )
        .await;
        let frame = rr.take_events(1).await;
        let id = frame[0].id.clone().unwrap();
        assert!(id > cursor, "ids strictly increase");
        gathered.push(id.clone());
        cursor = id;
        drop(rr);
    }
    let final_hist = historical(&client, &base, "demo").await;
    let final_ids = ids(&final_hist);
    let tail_ids: Vec<String> = final_ids[final_ids.len() - gathered.len()..].to_vec();
    assert_eq!(gathered, tail_ids, "no gaps/dups across reconnects");
    let _ = tail_id;

    // Restart: fresh server + fresh Store on the same file re-serves same ids.
    launched.stop();
    sleep(Duration::from_millis(100)).await;
    let store2 = Arc::new(Store::open(&path).unwrap());
    let launched2 = launch(store2).await;
    let base2 = launched2.base.clone();
    let hist_after = historical(&client, &base2, "demo").await;
    assert_eq!(ids(&hist_after), final_ids);
    let mid = &final_ids[final_ids.len() - 2];
    let mut r4 = connect_header(
        &stream_client,
        &format!("{base2}/api/v1/events?project=demo"),
        mid,
    )
    .await;
    let frame = r4.take_events(1).await;
    assert_eq!(
        frame[0].id.as_deref(),
        Some(final_ids.last().unwrap().as_str())
    );
    drop(r4);

    scenario_cap_and_slow().await;
}

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn setsockopt(fd: i32, level: i32, optname: i32, optval: *const u8, optlen: u32) -> i32;
}

async fn scenario_cap_and_slow() {
    // Stream cap + disconnect cleanup releasing the slot.
    let (_d1, _p1, store1) = temp_db();
    let cap_cfg = SseConfig {
        poll_interval: Duration::from_millis(20),
        heartbeat: Duration::from_secs(15),
        buffer: 8,
        send_timeout: Duration::from_secs(2),
        max_streams: 1,
    };
    let (launched, _path) = launch_with(store1, cap_cfg, UiMode::Enabled).await;
    let base = launched.base.clone();
    let client = http_client();
    let stream_client = streaming_client();
    let (s, b) = post_json(
        &client,
        &format!("{base}/api/v1/projects"),
        json!({"slug":"demo","name":"Demo"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");

    let mut first = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo"),
    )
    .await;
    // Drain replay so the producer is in its poll loop.
    let _ = first.take_events(1).await;
    let res = timeout(
        Duration::from_secs(5),
        stream_client
            .get(format!("{base}/api/v1/events?project=demo"))
            .bearer_auth(TOKEN)
            .send(),
    )
    .await
    .expect("cap connect timeout")
    .unwrap();
    assert_eq!(
        res.status().as_u16(),
        500,
        "over-cap must be rejected with existing INTERNAL_ERROR code"
    );
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["error"]["code"], "INTERNAL_ERROR");

    // Disconnect frees the slot (poll task stops and releases permit).
    drop(first);
    let mut reopened = false;
    for _ in 0..50 {
        let attempt = timeout(
            Duration::from_secs(2),
            stream_client
                .get(format!("{base}/api/v1/events?project=demo"))
                .bearer_auth(TOKEN)
                .send(),
        )
        .await;
        if let Ok(Ok(res)) = attempt
            && res.status().as_u16() == 200
        {
            let mut reader = SseReader {
                resp: res,
                buf: String::new(),
                pending: VecDeque::new(),
            };
            let frame = reader.next_frame_within(Duration::from_secs(5)).await;
            assert!(frame.is_some(), "reopened stream serves frames");
            reopened = true;
            break;
        }
        sleep(Duration::from_millis(100)).await;
    }
    assert!(reopened, "slot not freed after disconnect (producer leak?)");
    drop(launched);

    scenario_slow_client().await;
}

async fn scenario_slow_client() {
    let (_dir, path, store) = temp_db();
    let slow_cfg = SseConfig {
        poll_interval: Duration::from_millis(5),
        heartbeat: Duration::from_secs(15),
        buffer: 2,
        send_timeout: Duration::from_millis(300),
        max_streams: 64,
    };
    let (launched, _p) = launch_with(store.clone(), slow_cfg, UiMode::Enabled).await;
    let base = launched.base.clone();
    let client = http_client();
    let (s, b) = post_json(
        &client,
        &format!("{base}/api/v1/projects"),
        json!({"slug":"demo","name":"Demo"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");

    // Seed large-payload events directly so a non-reading client backs up
    // the bounded channel quickly.
    {
        let conn = raw_conn(&path);
        let pid = project_id(&conn, "demo");
        let base_id = max_event_id(&conn, &pid);
        let blob = "x".repeat(16 * 1024);
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        {
            let mut stmt = conn.prepare(
                "INSERT INTO events(id,project_id,type,entity_key,actor,source,payload,created_at) VALUES(?,?,?,?,?,?,?,?)",
            ).unwrap();
            for i in 0..800u128 {
                let payload = json!({"blob": blob, "n": i}).to_string();
                stmt.execute(rusqlite::params![
                    inc_ulid(&base_id, i + 1),
                    pid,
                    "ref.added",
                    "REF-001",
                    "local",
                    "http",
                    payload,
                    "2026-01-01T00:00:00.000Z"
                ])
                .unwrap();
            }
        }
        conn.execute_batch("COMMIT").unwrap();
    }

    // Raw client with a tiny receive buffer: reads headers, then stops.
    let addr: std::net::SocketAddr = launched.authority.parse().unwrap();
    let std_stream = std::net::TcpStream::connect(addr).unwrap();
    #[cfg(target_os = "linux")]
    unsafe {
        use std::os::unix::io::AsRawFd;
        let buf_size: i32 = 4096;
        let rc = setsockopt(
            std_stream.as_raw_fd(),
            1, // SOL_SOCKET
            8, // SO_RCVBUF
            &buf_size as *const i32 as *const u8,
            std::mem::size_of_val(&buf_size) as u32,
        );
        assert_eq!(rc, 0, "setsockopt SO_RCVBUF failed");
    }
    std_stream.set_nonblocking(true).unwrap();
    let mut raw = tokio::net::TcpStream::from_std(std_stream).unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let request = format!(
        "GET /api/v1/events?project=demo HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nAccept: text/event-stream\r\nConnection: close\r\n\r\n",
        launched.authority, TOKEN
    );
    raw.write_all(request.as_bytes()).await.unwrap();
    let mut header_buf = Vec::new();
    let mut byte = [0u8; 1];
    timeout(Duration::from_secs(10), async {
        loop {
            let n = raw.read(&mut byte).await.unwrap();
            assert!(n == 1, "eof before headers");
            header_buf.push(byte[0]);
            if header_buf.ends_with(b"\r\n\r\n") {
                break;
            }
        }
    })
    .await
    .expect("headers timeout");
    let headers = String::from_utf8_lossy(&header_buf).into_owned();
    assert!(headers.contains("200"), "slow connect headers: {headers}");
    assert!(
        headers.to_ascii_lowercase().contains("text/event-stream"),
        "{headers}"
    );

    // Do not read for a while: bounded producer must give up on us.
    sleep(Duration::from_secs(2)).await;

    // Other clients and the writer are unaffected.
    let stream_client = streaming_client();
    let mut other = connect(
        &stream_client,
        &format!("{base}/api/v1/events?project=demo"),
    )
    .await;
    // Other client is also behind 250 large events; just prove the server
    // still accepts and the poll loop is alive by reading a frame.
    let frame = other.next_frame_within(Duration::from_secs(10)).await;
    assert!(frame.is_some(), "healthy client starved by slow client");
    drop(other);
    let (s, b) = post_json(
        &client,
        &format!("{base}/api/v1/projects/demo/refs"),
        json!({"title":"After","version":"v1","sha256":HASH_A}),
    )
    .await;
    assert_eq!(s, 200, "{b}");

    // Now drain the slow socket: server must have dropped it (EOF).
    // Widen the receive window so kernel-queued bytes flush quickly;
    // EOF can only follow once the server has dropped the stream.
    #[cfg(target_os = "linux")]
    unsafe {
        use std::os::unix::io::AsRawFd;
        let buf_size: i32 = 1 << 20;
        let rc = setsockopt(
            raw.as_raw_fd(),
            1,
            8,
            &buf_size as *const i32 as *const u8,
            std::mem::size_of_val(&buf_size) as u32,
        );
        assert_eq!(rc, 0, "setsockopt SO_RCVBUF widen failed");
    }
    let drain = async {
        let mut buf = [0u8; 8192];
        loop {
            match timeout(Duration::from_secs(10), raw.read(&mut buf)).await {
                Ok(Ok(0)) => return true,
                Ok(Ok(_)) => continue,
                Ok(Err(_)) => return true,
                Err(_) => return false,
            }
        }
    };
    let terminated = timeout(Duration::from_secs(20), drain)
        .await
        .unwrap_or(false);
    assert!(
        terminated,
        "slow client was not dropped after bounded buffering filled"
    );
}

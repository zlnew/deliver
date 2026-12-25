use super::*;
use crate::Fixture;
use deliver_server::{
    auth::ServerConfig,
    mcp::{Mapping, mcp_http_router},
};
use tokio::net::TcpListener;

async fn http(mapping: Mapping, token: Option<&str>) -> Http {
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = socket.local_addr().unwrap();
    use axum::serve::ListenerExt;
    let socket = socket.tap_io(|stream| stream.set_nodelay(true).unwrap());
    let app = mcp_http_router(
        mapping,
        ServerConfig::new(addr, token.map(str::to_owned)).unwrap(),
    );
    tokio::spawn(async move {
        tokio::time::timeout(
            std::time::Duration::from_secs(30),
            axum::serve(socket, app).into_future(),
        )
        .await
        .unwrap()
        .unwrap()
    });
    Http {
        client: reqwest::Client::builder().no_proxy().build().unwrap(),
        url: format!("http://{addr}/mcp"),
        session: None,
        json: false,
    }
}
pub(crate) async fn exercise() {
    let f = Fixture::new();
    let h = http(f.api, Some("fixture-only")).await;
    for path in ["", "/health"] {
        assert_eq!(
            h.client
                .get(format!("{}{path}", h.url))
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        let r = h
            .client
            .post(format!("{}{path}", h.url))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401);
        assert_eq!(
            r.json::<Value>().await.unwrap()["error"]["code"],
            "UNAUTHORIZED"
        );
    }
    boundary(&h).await;
    let unused = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = ClientConfig {
        base_url: format!("http://{}", unused.local_addr().unwrap()),
        timeout: Duration::from_millis(300),
        ..Default::default()
    };
    // Hold the socket without accepting, so the timeout is deterministic.
    let proxy = Mapping::proxy(config, None).unwrap();
    let body = proxy.call("project_list", json!({})).await.unwrap();
    assert_eq!(
        body["structuredContent"]["error"]["code"],
        "DAEMON_UNREACHABLE"
    );
    for proxy in [false, true] {
        let f = Fixture::new();
        qualify(stdio(backend(&f, proxy).await).await, &f).await;
        let f = Fixture::new();
        qualify(
            Peer::Http(http(backend(&f, proxy).await, Some("fixture-only")).await),
            &f,
        )
        .await;
    }
}

use deliver_server::{
    client::ClientConfig,
    mcp::serve_stdio,
    routes::{AppState, api_router},
    wire::boundary_router,
};
use sha2::{Digest, Sha256};
use std::time::Duration;

async fn backend(f: &Fixture, proxy: bool) -> Mapping {
    if !proxy {
        return Mapping::new(f.db.clone(), Some("demo"), "unused");
    }
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = socket.local_addr().unwrap();
    let config = ServerConfig::new(addr, Some("fixture-only".into())).unwrap();
    let app = boundary_router(config, api_router(AppState::new(f.db.clone())));
    tokio::spawn(async move {
        tokio::time::timeout(
            Duration::from_secs(30),
            axum::serve(socket, app).into_future(),
        )
        .await
        .unwrap()
        .unwrap()
    });
    Mapping::proxy(
        ClientConfig {
            base_url: format!("http://{addr}"),
            token: Some("fixture-only".into()),
            ..Default::default()
        },
        Some("demo"),
    )
    .unwrap()
}

async fn stdio(mapping: Mapping) -> Peer {
    let (pipe, server) = tokio::io::duplex(8192);
    let (input, output) = tokio::io::split(server);
    tokio::spawn(async move {
        tokio::time::timeout(Duration::from_secs(30), serve_stdio(mapping, input, output))
            .await
            .unwrap()
            .unwrap()
    });
    let mut pipe = BufReader::new(pipe);
    pipe.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"tools/list\"}\n")
        .await
        .unwrap();
    error(response(&line(&mut pipe).await, &json!(0)), -32602);
    for bad in [b"Content-Length: 100\r\n".as_slice(), b"\xff\n", b"{\n"] {
        pipe.write_all(bad).await.unwrap();
        error(response(&line(&mut pipe).await, &Value::Null), -32700);
    }
    Peer::Stdio(pipe)
}

async fn boundary(h: &Http) {
    let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"wire","version":"1"}}}"#;
    for supplied in [
        vec!["Bearer wrong"],
        vec!["bearer fixture-only"],
        vec!["Basic fixture-only"],
        vec!["Bearer fixture-only", "Bearer fixture-only"],
    ] {
        let mut req = h
            .client
            .post(&h.url)
            .header("accept", ACCEPT)
            .header("content-type", "application/json")
            .body(init);
        for value in supplied {
            req = req.header("authorization", value);
        }
        assert_eq!(req.send().await.unwrap().status(), 401);
    }
    for suffix in ["x", "-foo"] {
        assert_eq!(
            h.client
                .post(format!("{}{suffix}", h.url))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    for (req, status) in [
        (
            h.post(init)
                .header("accept", ACCEPT)
                .header("host", "foreign.invalid"),
            403,
        ),
        (
            h.post(init)
                .header("accept", ACCEPT)
                .header("origin", "https://foreign.invalid"),
            403,
        ),
        (h.post(init).header("accept", "application/json"), 406),
        (
            h.post(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)
                .header("accept", ACCEPT)
                .header("mcp-protocol-version", REVISION),
            400,
        ),
    ] {
        assert_eq!(req.send().await.unwrap().status(), status);
    }
    let f = Fixture::new();
    let open = http(f.api, None).await;
    let r = open
        .client
        .post(open.url)
        .header("content-type", "application/json")
        .header("accept", ACCEPT)
        .body(init)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert!(r.headers().contains_key("mcp-session-id"));
    for token in [None, Some(" ".into())] {
        assert!(ServerConfig::new("0.0.0.0:7421".parse().unwrap(), token).is_err());
    }
}

const NAMES: [&str; 24] = [
    "project_list",
    "flow_get",
    "flow_set",
    "step_next",
    "step_beat",
    "step_done",
    "ref_upsert",
    "spec_draft",
    "req_upsert",
    "req_remove",
    "criteria_set",
    "spec_approve",
    "spec_get",
    "task_plan",
    "task_list",
    "task_get",
    "task_dispatch",
    "task_claim",
    "task_submit_artifact",
    "task_flag_ambiguity",
    "attest_submit",
    "task_evaluate",
    "attention_list",
    "attention_resolve",
];

async fn tool(peer: &mut Peer, name: &str, mut args: Value, expected: Option<&str>) -> Value {
    if name != "project_list" && args.get("project").is_none() {
        args["project"] = json!("demo");
    }
    let msg = peer
        .call(10, "tools/call", json!({"name":name,"arguments":args}))
        .await;
    let result = &msg["result"];
    assert_eq!(result["isError"], expected.is_some(), "{name}: {msg}");
    let body = &result["structuredContent"];
    assert_eq!(result["content"][0]["type"], "text");
    assert_eq!(
        serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap(),
        *body
    );
    assert_eq!(body["ok"], expected.is_none());
    assert_eq!(body["error"]["code"].as_str(), expected);
    body["data"].clone()
}

async fn qualify(mut peer: Peer, f: &Fixture) {
    let init = peer.init(1, "2000-01-01").await;
    assert_eq!(init["result"]["protocolVersion"], REVISION, "{init}");
    for cap in ["tools", "resources"] {
        assert!(init["result"]["capabilities"][cap].is_object());
    }
    peer.exchange(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
        .await;
    if let Peer::Http(h) = &peer {
        let ping = r#"{"jsonrpc":"2.0","id":99,"method":"ping"}"#;
        for req in [
            h.post(ping),
            h.post(ping).header("mcp-protocol-version", "2025-06-18"),
        ] {
            assert_eq!(
                req.header("accept", ACCEPT).send().await.unwrap().status(),
                400
            );
        }
        assert_eq!(
            h.client
                .post(&h.url)
                .bearer_auth("fixture-only")
                .header("accept", ACCEPT)
                .header("content-type", "application/json")
                .header("mcp-protocol-version", REVISION)
                .header("mcp-session-id", "unknown")
                .body(ping)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    let tools = peer.call(2, "tools/list", json!({})).await;
    let resources = peer.call(3, "resources/list", json!({})).await;
    let templates = peer.call(4, "resources/templates/list", json!({})).await;
    assert_eq!(resources["result"]["resources"], json!([]));
    let list = tools["result"]["tools"].as_array().unwrap();
    assert_eq!(
        list.iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect::<Vec<_>>(),
        NAMES
    );
    for t in list {
        assert!(!t["description"].as_str().unwrap().is_empty());
        assert_eq!(t["inputSchema"]["additionalProperties"], false);
    }
    let patterns = templates["result"]["resourceTemplates"].as_array().unwrap();
    assert_eq!(patterns.len(), 7);
    let frozen = json!([tools["result"], resources["result"], templates["result"]]);
    let flow_get = list.iter().find(|t| t["name"] == "flow_get").unwrap();
    assert_eq!(
        flow_get["inputSchema"]["properties"]["version"],
        json!({"type":"integer","minimum":1})
    );
    let submission = list
        .iter()
        .find(|t| t["name"] == "task_submit_artifact")
        .unwrap();
    assert_eq!(
        submission["inputSchema"]["properties"]["artifact_text"],
        json!({"type":"string","maxLength":262144})
    );
    assert!(submission["description"].as_str().unwrap().contains("The text is stored with the task and shown to reviewers. Once the task is finished it cannot be deleted. Never include secrets."));
    assert_eq!(
        hex::encode(Sha256::digest(frozen.to_string())),
        "7ac4eabd15e39b6e1261da2b9faa341a2eab446639377aa26187ef3d42ee2df3"
    );
    error(
        peer.call(20, "tools/call", json!({"name":"task_list","arguments":[]}))
            .await,
        -32602,
    );
    error(
        peer.call(21, "resources/read", json!({"uri":3})).await,
        -32602,
    );
    error(
        peer.call(5, "tools/call", json!({"name":"task_ready","arguments":{}}))
            .await,
        -32602,
    );
    error(
        peer.call(
            6,
            "resources/read",
            json!({"uri":"deliver://other/overview"}),
        )
        .await,
        -32002,
    );
    error(
        peer.call(7, "resources/read", json!({"uri":"deliver://demo/unknown"}))
            .await,
        -32002,
    );
    tool(
        &mut peer,
        "task_list",
        json!({"project":"other"}),
        Some("VALIDATION_ERROR"),
    )
    .await;
    for name in ["spec_approve", "req_remove", "attention_resolve"] {
        tool(
            &mut peer,
            name,
            json!({"project":"other","unknown":1}),
            Some("CONFIRM_REQUIRED"),
        )
        .await;
    }
    macro_rules! ok {
        ($name:literal,$args:tt) => {
            tool(&mut peer, $name, json!($args), None).await
        };
    }
    let projects = ok!("project_list",{"limit":1});
    assert_eq!(projects["projects"].as_array().unwrap().len(), 1);
    assert_eq!(projects["projects"][0]["slug"], "demo");
    ok!("ref_upsert",{"title":"Policy","version":"1","sha256":"a".repeat(64),"text_excerpt":"λ雪"});
    ok!("spec_draft",{"title":"Spec","content":"Revision λ"});
    for title in ["Primary", "Obsolete"] {
        ok!("req_upsert",{"spec_key":"SPEC-001","rev":1,"title":title,"body":"Body"});
    }
    ok!("req_remove",{"spec_key":"SPEC-001","rev":1,"req_key":"REQ-002","confirm":true});
    ok!("criteria_set",{"req_key":"REQ-001","mode":"append","criteria":[{"kind":"SPEC","description":"Check"}]});
    ok!("spec_approve",{"spec_key":"SPEC-001","rev":1,"confirm":true});
    assert_eq!(
        ok!("spec_get",{"spec_key":"SPEC-001"})["reqs"][0]["criteria"][0]["ac_key"],
        "AC-001"
    );
    ok!("task_plan",{"spec_key":"SPEC-001","rev":1,"tasks":[{"title":"First","risk":"low","ac_keys":["AC-001"]},{"title":"Second","risk":"low","ac_keys":["AC-001"]}]});
    assert_eq!(
        ok!("task_list",{"state":"DRAFT"})["tasks"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for key in ["TASK-001", "TASK-002"] {
        f.db.ready_task(crate::HUMAN, "demo", key).unwrap();
    }
    ok!("task_dispatch",{"task_keys":["TASK-001","TASK-002"]});
    for key in ["TASK-001", "TASK-002"] {
        ok!("task_claim",{"task_key":key});
    }
    // Tasks already claimed when the flow is saved keep the old workflow.
    let steps = json!({"start":"write","steps":{"write":{"do":"Write it.","minutes":5,"makes":"artifact","next":{"ok":"decide"}}}});
    assert_eq!(ok!("flow_set",{"flow":steps})["version"], 1);
    assert_eq!(ok!("flow_get",{"version":1})["body"], steps);
    assert_eq!(ok!("step_next", {})["waiting"], json!([]));
    for (name, args) in [
        (
            "step_beat",
            json!({"task_key":"TASK-001","take":"a".repeat(32)}),
        ),
        (
            "step_done",
            json!({"task_key":"TASK-001","take":"a".repeat(32),"answer":"ok"}),
        ),
    ] {
        tool(&mut peer, name, args, Some("TAKEN_BY_OTHER")).await;
    }

    let refused = json!({"flow":{"start":"write","steps":{"write":{"run":"sh x","minutes":5,"next":{"ok":"decide"}}}}});
    tool(&mut peer, "flow_set", refused, Some("VALIDATION_ERROR")).await;
    ok!("task_flag_ambiguity",{"task_key":"TASK-002","reason":"unclear"});
    assert_eq!(
        ok!("attention_list",{"status":"OPEN"})["items"][0]["attention_key"],
        "ATN-001"
    );
    tool(
        &mut peer,
        "task_evaluate",
        json!({"task_key":"TASK-002"}),
        Some("INVALID_TRANSITION"),
    )
    .await;
    ok!("attention_resolve",{"attention_key":"ATN-001","decision":"CANCEL","confirm":true});
    for (text, code) in [
        (Value::Null, "VALIDATION_ERROR"),
        (json!("a\0"), "VALIDATION_ERROR"),
        (json!("é".repeat(131073)), "VALIDATION_ERROR"),
        (json!("\u{1}".repeat(262144)), "VALIDATION_ERROR"),
        (json!("bad"), "ARTIFACT_HASH_MISMATCH"),
    ] {
        tool(&mut peer,"task_submit_artifact",json!({"task_key":"TASK-001","artifact_uri":"out/test","artifact_hash":"c".repeat(64),"artifact_text":text}),Some(code)).await;
    }
    let text = "é".repeat(131072);
    ok!("task_submit_artifact",{"task_key":"TASK-001","artifact_uri":"out/test","artifact_hash":hex::encode(Sha256::digest(text.as_bytes())),"artifact_text":text});
    let shown = ok!("task_get",{"task_key":"TASK-001"});
    assert_eq!(shown["file"]["size_bytes"], 262144);
    assert!(!shown.to_string().contains("ééé"));
    ok!("task_submit_artifact",{"task_key":"TASK-001","artifact_uri":"https://example.invalid/proof","artifact_hash":"c".repeat(64)});
    assert_eq!(
        ok!("attest_submit",{"task_key":"TASK-001","ac_key":"AC-001","artifact_hash":"c".repeat(64),"status":"PASS"})
            ["grant_key"],
        "GRT-001"
    );
    assert_eq!(
        ok!("task_get",{"task_key":"TASK-001"})["claimed_by"],
        "wire"
    );
    for (i, (pattern, path, needle)) in [
        ("overview", "overview", ""),
        ("refs", "refs", ""),
        ("refs/{ref_key}", "refs/REF-001", "λ雪"),
        ("specs/{spec_key}", "specs/SPEC-001", "Revision λ"),
        ("tasks/{task_key}", "tasks/TASK-001", ""),
        ("attention", "attention", ""),
        ("grants/{grant_key}", "grants/GRT-001", ""),
    ]
    .into_iter()
    .enumerate()
    {
        let mime = if needle.is_empty() {
            "application/json"
        } else {
            "text/markdown"
        };
        assert_eq!(
            patterns[i]["uriTemplate"],
            format!("deliver://{{project}}/{pattern}")
        );
        assert_eq!(patterns[i]["mimeType"], mime);
        let uri = format!("deliver://demo/{path}");
        let reply = peer.call(11, "resources/read", json!({"uri":uri})).await;
        let resource = &reply["result"]["contents"][0];
        assert_eq!(resource["uri"], uri, "{reply}");
        assert_eq!(resource["mimeType"], mime);
        let text = resource["text"].as_str().unwrap();
        if needle.is_empty() {
            assert_eq!(serde_json::from_str::<Value>(text).unwrap()["ok"], true);
        } else {
            assert!(text.contains(needle));
        }
    }
    error(peer.init(12, REVISION).await, -32600);
    if let Peer::Http(h) = &peer {
        let deletion = h
            .client
            .delete(&h.url)
            .bearer_auth("fixture-only")
            .header("mcp-session-id", h.session.as_ref().unwrap())
            .header("mcp-protocol-version", REVISION)
            .send()
            .await
            .unwrap();
        assert_eq!(deletion.status(), 202);
        let stale = h
            .post(r#"{"jsonrpc":"2.0","id":13,"method":"ping"}"#)
            .header("accept", ACCEPT)
            .header("mcp-protocol-version", REVISION)
            .send()
            .await
            .unwrap();
        assert_eq!(stale.status(), 404);
    }
    if let Peer::Stdio(mut io) = peer {
        io.shutdown().await.unwrap();
        assert_eq!(io.read_line(&mut String::new()).await.unwrap(), 0);
    }
}

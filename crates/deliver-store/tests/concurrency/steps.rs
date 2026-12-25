use super::*;
const KEY: &str = "TASK-001";
const OTHER: Audit<'static> = Audit {
    actor: "bob",
    ..CLI
};
const START: i64 = 1700000000;
fn flow() -> Value {
    json!({"start":"work","steps":{
     "work":{"do":"Build","minutes":2,"makes":"artifact","next":{"ok":"check","retry":"work","ask":"person"}},
     "check":{"run":"test","minutes":2,"proves":["DETERMINISTIC"],"good":"ok","next":{"ok":"review","bad":"work","retry":"check"}},
     "review":{"do":"Review","not":["work"],"minutes":2,"proves":["SPEC"],"good":"ok","next":{"ok":"decide","bad":"work","ask":"person"}}
    }})
}
fn setup(risk: &str, f: Value) -> (tempfile::TempDir, Store, Connection) {
    let (dir, s, c) = review_fixture();
    s.plan_tasks(
        CLI,
        "one",
        "SPEC-001",
        1,
        &[planned_risk(risk, &["AC-001", "AC-002"])],
    )
    .unwrap();
    s.ready_task(CLI, "one", KEY).unwrap();
    s.dispatch_tasks(CLI, "one", &[KEY]).unwrap();
    s.set_flow(CLI, "one", &f).unwrap();
    (dir, s, c)
}
fn next(s: &Store, a: Audit) -> Value {
    s.next(a, "one", &["test"]).unwrap().body["data"].clone()
}
fn artifact(hash: &str) -> Value {
    json!({"artifact_uri":"urn:build","artifact_hash":hash})
}
fn finish(s: &Store, a: Audit, t: &Value, answer: &str) -> Value {
    let mut body = json!({"take":t["take"],"answer":answer,"note":"details"});
    if t["step"] == "work" && answer == "ok" {
        body["artifact"] = artifact(BUILD);
    }
    s.done(a, "one", KEY, &body).unwrap().body["data"].clone()
}
fn work(s: &Store) {
    finish(s, CLI, &next(s, CLI), "ok");
}
#[test]
fn late_answer() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    let s = at(s, START + 120);
    let shown = s.show_task("one", KEY).unwrap();
    assert_eq!(shown["holder"]["until"], t["until"]);
    assert!(!shown.to_string().contains(t["take"].as_str().unwrap()));
    let body = json!({"take":t["take"],"answer":"no"});
    assert!(matches!(
        s.done(CLI, "one", KEY, &body),
        Err(StoreError::TimeIsUp)
    ));
    assert!(matches!(
        s.beat(CLI, "one", KEY, t["take"].as_str().unwrap(), None),
        Err(StoreError::TimeIsUp)
    ));
    let b = next(&s, OTHER);
    assert_eq!(b["notes"][0]["answer"], "timeout");
    assert_eq!(
        s.show_task("one", KEY).unwrap()["steps"][0]["answer"],
        "timeout"
    );
    assert!(matches!(
        s.done(CLI, "one", KEY, &body),
        Err(StoreError::TimeIsUp)
    ));
    finish(&s, OTHER, &b, "ok");
    finish(&s, OTHER, &next(&s, OTHER), "ok");
    assert_eq!(next(&s, CLI)["waiting"][0]["reason"], "SAME_NAME");
}
#[test]
fn worker_cannot_review() {
    let (_d, s, _) = setup("low", flow());
    work(&s);
    finish(&s, CLI, &next(&s, CLI), "ok");
    assert_eq!(next(&s, CLI)["waiting"][0]["reason"], "SAME_NAME");
}
#[test]
fn cannot_run() {
    let (_d, s, _) = setup("low", flow());
    work(&s);
    assert_eq!(
        s.next(CLI, "one", &["other"]).unwrap().body["data"]["waiting"][0]["reason"],
        "CANNOT_RUN"
    );
}
#[test]
fn ten_connections() {
    let (d, _s, _) = setup("low", flow());
    let gate = std::sync::Arc::new(std::sync::Barrier::new(10));
    let jobs: Vec<_> = (0..10)
        .map(|i| {
            let s = at(Store::open(d.path().join("test.db")).unwrap(), START);
            let gate = gate.clone();
            thread::spawn(move || {
                gate.wait();
                next(
                    &s,
                    Audit {
                        actor: &format!("agent{i}"),
                        ..CLI
                    },
                )
            })
        })
        .collect();
    let results: Vec<_> = jobs.into_iter().map(|j| j.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|v| v["take"].is_string()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|v| v["waiting"][0]["reason"] == "WITH_SOMEBODY" && v.get("take").is_none())
            .count(),
        9
    );
}
#[test]
fn decision_only_at_end() {
    for risk in ["low", "high"] {
        let (_d, s, c) = setup(risk, flow());
        let mut version = flow();
        version["start"] = json!("start");
        version["steps"]["start"] = json!({"do":"Read","minutes":1,"next":{"ok":"work"}});
        s.set_flow(CLI, "one", &version).unwrap();
        let a = Audit {
            key: Some("once"),
            ..CLI
        };
        let t = next(&s, a);
        assert_eq!(next(&s, a), t);
        assert_eq!(t["step"], "start");
        assert_eq!(t["spec"]["content"], "intent");
        assert_eq!(t["criteria"].as_array().unwrap().len(), 2);
        let mut newer = flow();
        newer["steps"]["check"]["run"] = json!("other");
        s.set_flow(CLI, "one", &newer).unwrap();
        let result = finish(&s, a, &t, "ok");
        assert_eq!(finish(&s, a, &t, "ok"), result);
        work(&s);
        finish(&s, CLI, &next(&s, CLI), "bad");
        assert_eq!(scalar(&c, "SELECT status FROM attestations"), "FAIL");
        let t = next(&s, CLI);
        assert_eq!(t["try"], 2);
        s.done(
            CLI,
            "one",
            KEY,
            &json!({"take":t["take"],"answer":"ok","artifact":artifact(&"b".repeat(64))}),
        )
        .unwrap();
        assert_eq!(
            scalar(&c, "SELECT void_reason FROM attestations"),
            "ARTIFACT_HASH_CHANGED"
        );
        finish(&s, CLI, &next(&s, CLI), "ok");
        let review = next(&s, OTHER);
        c.execute_batch("CREATE TRIGGER fail_last BEFORE INSERT ON events WHEN NEW.type='step.ended' BEGIN SELECT RAISE(ABORT,'fail'); END").unwrap();
        let before = state(&c);
        assert!(
            s.done(
                OTHER,
                "one",
                KEY,
                &json!({"take":review["take"],"answer":"ok"})
            )
            .is_err()
        );
        assert_eq!(state(&c), before);
        assert_eq!(
            scalar(&c, "SELECT json_array(count(*)) FROM attestations"),
            "[2]"
        );
        assert_eq!(scalar(&c, "SELECT step FROM tasks"), "review");
        c.execute_batch("DROP TRIGGER fail_last").unwrap();
        let result = finish(&s, OTHER, &review, "ok");
        assert_eq!(result["decision"], "AUTO");
        assert!(result["grant_key"].is_string());
        assert_eq!(next(&s, CLI), json!({"task_key":null,"waiting":[]}));
        assert!(
            !scalar(&c, "SELECT group_concat(payload) FROM events")
                .contains(t["take"].as_str().unwrap())
        );
    }
}
#[test]
fn invalid_capabilities() {
    let (_d, s, _) = setup("low", flow());
    for can in [vec!["bad name"], vec!["a"; 41]] {
        assert!(matches!(
            s.next(CLI, "one", &can),
            Err(StoreError::Validation)
        ));
    }
}

#[test]
fn progress_limit() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    let take = t["take"].as_str().unwrap();
    assert!(matches!(
        s.beat(CLI, "one", KEY, take, Some(&"é".repeat(201))),
        Err(StoreError::Validation)
    ));
}

#[test]
fn wrong_holder() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    let take = t["take"].as_str().unwrap();
    assert!(matches!(
        s.beat(OTHER, "one", KEY, take, None),
        Err(StoreError::TakenByOther)
    ));
    assert!(matches!(
        s.done(OTHER, "one", KEY, &json!({"answer":"other","take":take})),
        Err(StoreError::TakenByOther)
    ));
}

#[test]
fn wrong_task() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    assert!(matches!(
        s.done(
            CLI,
            "one",
            "TASK-002",
            &json!({"answer":"other","take":t["take"]})
        ),
        Err(StoreError::TakenByOther)
    ));
}

#[test]
fn unlisted_answer() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    assert!(matches!(
        s.done(CLI, "one", KEY, &json!({"answer":"other","take":t["take"]})),
        Err(StoreError::AnswerNotAllowed)
    ));
}

#[test]
fn answered_take_is_closed() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    finish(&s, CLI, &t, "ok");
    assert!(matches!(
        s.done(CLI, "one", KEY, &json!({"answer":"other","take":t["take"]})),
        Err(StoreError::TakenByOther)
    ));
}

fn invalid_work(mut body: Value) {
    let (_d, s, _) = setup("low", flow());
    body["take"] = next(&s, CLI)["take"].clone();
    assert!(matches!(
        s.done(CLI, "one", KEY, &body),
        Err(StoreError::Validation)
    ));
}

#[test]
fn work_needs_artifact() {
    invalid_work(json!({"answer":"ok"}));
}

#[test]
fn retry_forbids_artifact() {
    invalid_work(json!({"answer":"retry","artifact":artifact(BUILD)}));
}

#[test]
fn person_needs_note() {
    invalid_work(json!({"answer":"ask"}));
}

#[test]
fn person_forbids_artifact() {
    invalid_work(json!({"answer":"ask","note":"why","artifact":artifact(BUILD)}));
}

#[test]
fn copy_must_match() {
    let (_d, s, _) = setup("low", flow());
    let t = next(&s, CLI);
    let take = t["take"].as_str().unwrap();
    let mut copy = artifact(BUILD);
    copy["artifact_text"] = json!("wrong");
    assert!(matches!(
        s.done(
            CLI,
            "one",
            KEY,
            &json!({"answer":"ok","take":take,"artifact":copy})
        ),
        Err(StoreError::CopyMismatch { .. })
    ));
}

#[test]
fn check_forbids_artifact() {
    let (_d, s, _) = setup("low", flow());
    work(&s);
    let check = next(&s, CLI);
    assert!(matches!(
        s.done(
            CLI,
            "one",
            KEY,
            &json!({"answer":"ok","take":check["take"],"artifact":artifact(BUILD)})
        ),
        Err(StoreError::Validation)
    ));
}
#[test]
fn cannot_claim_directly() {
    let (_d, s, _) = setup("low", flow());
    assert!(matches!(
        s.claim_task(CLI, "one", KEY, None),
        Err(StoreError::InvalidTransition)
    ));
}

#[test]
fn cannot_submit_directly() {
    let (_d, s, _) = setup("low", flow());
    next(&s, CLI);
    assert!(matches!(
        s.submit_artifact(CLI, "one", KEY, &artifact(BUILD)),
        Err(StoreError::InvalidTransition)
    ));
}

#[test]
fn cannot_attest_directly() {
    let (_d, s, _) = setup("low", flow());
    work(&s);
    assert!(matches!(
        s.attest(
            CLI,
            "one",
            KEY,
            &json!({"ac_key":"AC-001","status":"PASS","artifact_hash":BUILD})
        ),
        Err(StoreError::InvalidTransition)
    ));
}

#[test]
fn cannot_evaluate_directly() {
    let (_d, s, _) = setup("low", flow());
    work(&s);
    assert!(matches!(
        s.evaluate_task(CLI, "one", KEY),
        Err(StoreError::InvalidTransition)
    ));
}
#[test]
fn ac010_flags_required_and_restricted() {
    let (_d, s, _) = setup("low", flag_flow());
    let t = next(&s, CLI);
    assert!(t.get("flags").unwrap().is_null());
    assert_eq!(t["allowed_flags"]["db"], "Adds a table");
    for bad in [
        json!(null),
        json!({}),
        json!([{"name":"other","because":["x"]}]),
        json!([{"name":"db","because":["x"]},{"name":"db","because":["y"]}]),
        json!([{"name":"db","because":[]}]),
        json!([{"name":"db","because":[" "]}]),
        json!([{"name":"db","because":["x".repeat(301)]}]),
        json!([{"name":"db","because":vec!["x";21]}]),
        json!([{"name":"db","because":["x"],"ask":false}]),
    ] {
        assert!(matches!(
            s.done(
                CLI,
                "one",
                KEY,
                &json!({"take":t["take"],"answer":"ok","artifact":artifact(BUILD),"flags":bad})
            ),
            Err(StoreError::InvalidFlags)
        ));
    }
    for answer in ["ask", "retry"] {
        assert!(matches!(
            s.done(
                CLI,
                "one",
                KEY,
                &json!({"take":t["take"],"answer":answer,"note":"why","flags":[]})
            ),
            Err(StoreError::InvalidFlags)
        ));
    }
    assert!(matches!(
        s.done(
            CLI,
            "one",
            KEY,
            &json!({"take":t["take"],"answer":"ok","artifact":artifact(BUILD)})
        ),
        Err(StoreError::InvalidFlags)
    ));
    report(&s, &t, json!([]));
    let check = next(&s, CLI);
    assert!(matches!(
        s.done(
            CLI,
            "one",
            KEY,
            &json!({"take":check["take"],"answer":"ok","flags":[]})
        ),
        Err(StoreError::InvalidFlags)
    ));
}
fn flag_flow() -> Value {
    let mut f = flow();
    f["flags"] = json!({"db":{"means":"Adds a table","ask":true},"cost":{"means":"Costs money","ask":true},"info":{"means":"Read it","ask":false}});
    f["steps"]["work"]["flags"] = json!(true);
    f["steps"]["review"]["next"]["ok"] = json!("second");
    f["steps"]["second"] =
        json!({"do":"Second","minutes":2,"when":"flagged","else":"third","next":{"ok":"decide"}});
    f["steps"]["third"] =
        json!({"do":"Third","minutes":2,"when":"flagged","else":"decide","next":{"ok":"decide"}});
    f
}
fn report(s: &Store, t: &Value, flags: Value) {
    s.done(
        CLI,
        "one",
        KEY,
        &json!({"take":t["take"],"answer":"ok","artifact":artifact(BUILD),"flags":flags}),
    )
    .unwrap();
}
#[test]
fn ac011_flag_decision() {
    for flags in [
        json!([]),
        json!([{"name":"info","because":["note"]}]),
        json!([{"name":"db","because":["orders"]},{"name":"cost","because":["fees"]}]),
    ] {
        let (_d, s, c) = setup("high", flag_flow());
        report(&s, &next(&s, CLI), flags.clone());
        let check = next(&s, CLI);
        assert_eq!(check["flags"], s.show_task("one", KEY).unwrap()["flags"]);
        assert_eq!(check["flags"][0]["name"], flags[0]["name"]);
        finish(&s, CLI, &check, "ok");
        let mut result = finish(&s, OTHER, &next(&s, OTHER), "ok");
        if flags != json!([]) {
            let t = next(&s, OTHER);
            assert_eq!(t["step"], "second");
            result = finish(&s, OTHER, &t, "ok");
        } else {
            assert_eq!(
                s.show_task("one", KEY).unwrap()["steps"]
                    .as_array()
                    .unwrap()
                    .len(),
                3
            );
        }
        if flags[0]["name"] == "db" {
            let events = scalar(
                &c,
                "SELECT group_concat(payload) FROM events WHERE type='step.ended'",
            );
            assert!(events.contains("db") && !events.contains("orders"));
            assert_eq!(result["decision"], "NEEDS_ATTENTION");
            assert_eq!(result["reasons"][0]["code"], "FLAG_NOT_ALLOWED");
            assert_eq!(result["reasons"][0]["flag"], "db");
            for word in ["db", "Adds a table", "orders"] {
                assert!(
                    result["reasons"][0]["detail"]
                        .as_str()
                        .unwrap()
                        .contains(word)
                );
            }
            assert_eq!(result["reasons"][1]["flag"], "cost");
            s.resolve_attention(CLI, "one", ATN, decision(Approve))
                .unwrap();
            assert_eq!(
                scalar(
                    &c,
                    "SELECT CAST(json_array_length(reasons_json) AS TEXT) FROM attention_items"
                )
                .parse::<usize>()
                .unwrap(),
                2
            );
        } else {
            assert_eq!(result["decision"], "AUTO");
        }
    }
}
#[test]
fn ac010_identical_work_forgets_flags() {
    let mut f = flag_flow();
    f["steps"]["work"]["flags"] = json!(false);
    f["steps"]["check"]["flags"] = json!(true);
    let (_d, s, _) = setup("low", f);
    work(&s);
    let check = next(&s, CLI);
    s.done(
        CLI,
        "one",
        KEY,
        &json!({"take":check["take"],"answer":"bad","flags":[{"name":"db","because":["orders"]}]}),
    )
    .unwrap();
    assert_eq!(s.show_task("one", KEY).unwrap()["flags"][0]["ask"], true);
    work(&s);
    assert!(next(&s, CLI).get("flags").unwrap().is_null());
}
#[test]
fn beat_and_timeout_limit() {
    let mut f = flow();
    f["steps"]["check"]["tries"] = json!(1);
    let (_d, s, c) = setup("low", f);
    let t = next(&s, CLI);
    let s = at(s, START + 30);
    assert_eq!(
        s.beat(CLI, "one", KEY, t["take"].as_str().unwrap(), Some("busy"))
            .unwrap()
            .body["data"]["until"],
        t["until"]
    );
    finish(&s, CLI, &t, "ok");
    let t = next(&s, CLI);
    assert_eq!(t["until"], "2023-11-14T22:14:50.000Z");
    for (sec, until) in [
        (80, "2023-11-14T22:15:40.000Z"),
        (135, "2023-11-14T22:15:50.000Z"),
    ] {
        let b = at(Store::open(_d.path().join("test.db")).unwrap(), START + sec);
        assert_eq!(
            b.beat(CLI, "one", KEY, t["take"].as_str().unwrap(), None)
                .unwrap()
                .body["data"]["until"],
            until
        );
    }
    assert!(next(&at(s, START + 150), CLI)["task_key"].is_null());
    assert!(scalar(&c, "SELECT reasons_json FROM attention_items").contains("TRIES_USED"));
}
#[test]
fn cancel_stops_take() {
    revision_and_stop("cancel");
}

#[test]
fn ambiguity_stops_take() {
    revision_and_stop("flag");
}

#[test]
fn drift_stops_take() {
    revision_and_stop("drift");
}

fn revision_and_stop(action: &str) {
    let mut f = flow();
    f["steps"]["work"]["tries"] = json!(1);
    let (_d, s, c) = setup("low", f);
    work(&s);
    finish(&s, CLI, &next(&s, CLI), "bad");
    assert!(scalar(&c, "SELECT reasons_json FROM attention_items").contains("details"));
    s.resolve_attention(
        CLI,
        "one",
        ATN,
        ResolveRequest {
            comment: Some("change"),
            ..decision(RequestRevision)
        },
    )
    .unwrap();
    let t = next(&s, CLI);
    assert_eq!(t["try"], 1);
    assert!(t["notes"].to_string().contains("change"));
    match action {
        "cancel" => {
            s.cancel_task(CLI, "one", KEY, "stop", true).unwrap();
        }
        "flag" => {
            s.flag_ambiguity(CLI, "one", KEY, "why").unwrap();
        }
        _ => {
            s.draft_spec(CLI, "one", "SPEC-001", "changed").unwrap();
            s.approve_spec(CLI, "one", "SPEC-001", 2, true, None)
                .unwrap();
        }
    }
    assert!(matches!(
        s.done(CLI, "one", KEY, &json!({"answer":"retry","take":t["take"]})),
        Err(StoreError::TakenByOther)
    ));
    assert!(next(&s, CLI)["task_key"].is_null());
    let shown = s.show_task("one", KEY).unwrap();
    assert_eq!(shown["holder"], Value::Null);
    assert_eq!(shown["steps"][0]["answer"], "stopped");
    if action == "drift" {
        s.resolve_attention(
            CLI,
            "one",
            "ATN-002",
            ResolveRequest {
                to_rev: Some(2),
                ac_keys: Some(&["AC-005", "AC-006"]),
                ..decision(RepinSpec)
            },
        )
        .unwrap();
        s.ready_task(CLI, "one", KEY).unwrap();
        s.dispatch_tasks(CLI, "one", &[KEY]).unwrap();
        assert_eq!(next(&s, CLI)["try"], 1);
    }
}

#[test]
fn only_completed_checks_since_the_latest_work_exclude_a_reviewer() {
    let mut f = flow();
    f["steps"]["review"]["not"] = json!(["work", "check"]);
    f["steps"]["check"]["tries"] = json!(4);
    let (_dir, s, c) = setup("low", f);
    work(&s);
    finish(&s, OTHER, &next(&s, OTHER), "retry");
    assert_eq!(
        scalar(&c, "SELECT json_array(count(*)) FROM attestations"),
        "[0]"
    );
    finish(&s, OTHER, &next(&s, OTHER), "ok");
    assert_eq!(next(&s, OTHER)["waiting"][0]["reason"], "SAME_NAME");
    let third = Audit {
        actor: "third",
        ..CLI
    };
    finish(&s, third, &next(&s, third), "bad");
    work(&s);
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array(count(*)) FROM attestations WHERE voided_at IS NULL"
        ),
        "[0]"
    );
    next(&s, OTHER);
    let s = at(s, START + 60);
    finish(&s, CLI, &next(&s, CLI), "ok");
    let t = next(&s, OTHER);
    assert_eq!(t["step"], "review");
    assert_eq!(finish(&s, OTHER, &t, "ask")["state"], "NEEDS_ATTENTION");
    assert_eq!(
        scalar(
            &c,
            "SELECT json_array(count(*)) FROM attestations WHERE voided_at IS NULL"
        ),
        "[1]"
    );
}

#[test]
fn old_claim_stays_outside_the_flow() {
    let (_dir, s, _) = review_fixture();
    review_task(&s, &["AC-001"]);
    s.set_flow(CLI, "one", &flow()).unwrap();
    assert_eq!(next(&s, CLI), json!({"task_key":null,"waiting":[]}));
    submit_build(&s, KEY, BUILD);
    s.evaluate_task(CLI, "one", KEY).unwrap();
}

#[test]
fn first_take_rechecks_dependencies() {
    let (_dir, s, c) = setup("low", flow());
    s.plan_tasks(CLI, "one", "SPEC-001", 1, &[planned(&["AC-001"], &[])])
        .unwrap();
    c.execute_batch("INSERT INTO task_dependencies SELECT a.id,b.id FROM tasks a,tasks b WHERE a.task_key='TASK-001' AND b.task_key='TASK-002'").unwrap();
    assert_eq!(next(&s, CLI), json!({"task_key":null,"waiting":[]}));
}

#[test]
fn ac011_revision_replaces_report_and_override_seals_each_flag() {
    let mut f = flag_flow();
    f["steps"]["review"]["flags"] = json!(true);
    let (_d, s, c) = setup("low", f);
    for revision in [true, false] {
        report(
            &s,
            &next(&s, CLI),
            json!([{"name":"info","because":["read"]}]),
        );
        finish(&s, CLI, &next(&s, CLI), "ok");
        let review = next(&s, OTHER);
        assert_eq!(review["flags"][0]["name"], "info");
        s.done(OTHER,"one",KEY,&json!({"take":review["take"],"answer":"ok","flags":[{"name":"db","because":["orders"]},{"name":"cost","because":["fees"]}]})).unwrap();
        let t = next(&s, OTHER);
        assert_eq!(t["flags"].as_array().unwrap().len(), 2);
        let result = finish(&s, OTHER, &t, "ok");
        let key = result["attention_key"].as_str().unwrap();
        if revision {
            s.resolve_attention(
                CLI,
                "one",
                key,
                ResolveRequest {
                    comment: Some("change"),
                    ..decision(RequestRevision)
                },
            )
            .unwrap();
        } else {
            s.resolve_attention(CLI, "one", key, exception()).unwrap();
            let sealed: Value = serde_json::from_str(&scalar(
                &c,
                "SELECT override_reasons_json FROM delivery_grants",
            ))
            .unwrap();
            assert_eq!(sealed, result["reasons"]);
            assert_eq!(sealed[0]["flag"], "db");
            assert_eq!(sealed[1]["flag"], "cost");
        }
    }
}

#[test]
fn ac011_missing_report_cannot_skip_review() {
    let (_d, s, c) = setup("low", flag_flow());
    report(&s, &next(&s, CLI), json!([]));
    finish(&s, CLI, &next(&s, CLI), "ok");
    let t = next(&s, OTHER);
    c.execute("UPDATE tasks SET flags_json=NULL", []).unwrap();
    assert!(matches!(
        s.done(OTHER, "one", KEY, &json!({"take":t["take"],"answer":"ok"})),
        Err(StoreError::InvalidData)
    ));
}

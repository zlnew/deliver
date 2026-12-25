//! The rules a flow must follow before it is saved.
use deliver_core::flow::{Flow, Reason};
use serde_json::{Value, json};

fn good() -> Value {
    json!({"start":"work","steps":{
        "work":{"do":"Do the task.","minutes":60,"makes":"artifact","next":{"ok":"check","ask":"person"}},
        "check":{"run":"check","minutes":30,"flags":true,"proves":["DETERMINISTIC"],"good":"ok","next":{"ok":"review","failed":"work"}},
        "review":{"do":"Look for what is wrong.","minutes":30,"tries":5,"not":["work"],"proves":["SPEC"],"good":"pass","next":{"pass":"second","changes":"work"}},
        "second":{"do":"Look again.","minutes":30,"when":"flagged","else":"decide","not":["work","review"],"next":{"pass":"decide","changes":"work"}}},
      "flags":{"database":{"means":"It changes how your data is stored.","ask":true}}})
}

/// The good flow with one value changed, or removed with null.
fn with(pointer: &str, value: Value) -> Value {
    let mut flow = good();
    let (parent, key) = pointer.rsplit_once('/').unwrap();
    let parent = flow.pointer_mut(parent).unwrap().as_object_mut().unwrap();
    if value.is_null() {
        parent.remove(key).unwrap();
    } else {
        parent.insert(key.into(), value);
    }
    flow
}

#[track_caller]
fn refused(flow: Value, reason: Reason, at: Option<&str>) {
    let error = Flow::parse(&flow).unwrap_err();
    assert_eq!((error.reason, error.at.as_deref()), (reason, at), "{flow}");
}

#[test]
fn a_good_flow_and_a_small_one() {
    let flow = Flow::parse(&good()).unwrap();
    assert_eq!(flow.steps["work"].tries(), 3);
    assert_eq!(flow.steps["review"].tries(), 5);
    Flow::parse(&json!({"start":"write","steps":{
        "write":{"do":"Write it.","minutes":1,"makes":"artifact","next":{"ok":"decide"}}}}))
    .unwrap();
}

#[test]
fn only_the_documented_fields() {
    for flow in [
        json!(null),
        json!([]),
        json!({"start":"work"}),
        json!({"start":"work","steps":[]}),
        json!({"start":"work","steps":{"work":["x"]}}),
        with("/steps/work/command", json!("rm")),
        with("/steps/work/makes", json!("money")),
        with("/steps/second/when", json!("always")),
        // A score and a sign-off are not an answer of a step.
        with("/steps/review/proves", json!(["EVAL"])),
        with("/steps/review/proves", json!(["HUMAN"])),
        with("/flags/database", json!(["x", true])),
        with("/extra", json!(1)),
    ] {
        refused(flow, Reason::Shape, None);
    }
    for (path, value, at) in [
        ("/steps/work/run", json!("check"), "work"),
        ("/steps/work/do", json!(null), "work"),
        ("/steps/work/do", json!("  "), "work"),
        ("/steps/work/do", json!("x".repeat(2001)), "work"),
        ("/steps/work/minutes", json!(0), "work"),
        ("/steps/work/minutes", json!(1441), "work"),
        ("/steps/work/tries", json!(0), "work"),
        ("/steps/work/tries", json!(21), "work"),
        ("/steps/work/next", json!({}), "work"),
        ("/steps/second/else", json!(null), "second"),
        ("/steps/second/when", json!(null), "second"),
        ("/steps/review/good", json!(null), "review"),
        ("/steps/review/proves", json!(null), "review"),
        (
            "/flags/database",
            json!({"means":" ","ask":true}),
            "database",
        ),
    ] {
        refused(with(path, value), Reason::Shape, Some(at));
    }
    let many: serde_json::Map<_, _> = (0..41)
        .map(|n| (format!("s{n}"), good()["steps"]["work"].clone()))
        .collect();
    refused(with("/steps", json!(many)), Reason::Shape, None);
}

#[test]
fn a_command_line_is_refused() {
    for run in [
        "node check.mjs",
        "./check",
        "../check",
        "check;rm",
        "$(check)",
        "check.sh",
        "Check",
        "",
        "-c",
    ] {
        refused(
            with("/steps/check/run", json!(run)),
            Reason::Name,
            Some("check"),
        );
    }
    refused(
        with("/steps/work/next", json!({"ok now":"check"})),
        Reason::Name,
        Some("work"),
    );
    refused(
        with("/flags/Data base", json!({"means":"x","ask":true})),
        Reason::Name,
        None,
    );
    let long = "a".repeat(41);
    refused(
        with(&format!("/flags/{long}"), json!({"means":"x","ask":true})),
        Reason::Name,
        None,
    );
}

#[test]
fn the_decision_belongs_to_deliver() {
    let step = good()["steps"]["work"].clone();
    for name in ["decide", "person", "end"] {
        refused(
            with(&format!("/steps/{name}"), step.clone()),
            Reason::Name,
            Some(name),
        );
    }
    // There is no other end.
    refused(
        with("/steps/second/next", json!({"pass":"end"})),
        Reason::Unknown,
        Some("second"),
    );
    // Going straight from work to the decision skips the flag check.
    refused(
        with("/steps/work/next/skip", json!("decide")),
        Reason::NobodyLooked,
        Some("work"),
    );
    refused(
        with("/steps/work/makes", json!(null)),
        Reason::NoWork,
        Some("check"),
    );
    refused(
        json!({"start":"a","steps":{"a":{"do":"x","minutes":1,"next":{"ok":"decide"}}}}),
        Reason::NoWork,
        Some("a"),
    );
}

#[test]
fn flagged_step_needs_an_earlier_flag_check() {
    let mut flow = with("/steps/work/next/ok", json!("early"));
    flow["steps"]["early"] = json!({"do":"Look again.","minutes":1,"when":"flagged",
        "else":"check","next":{"pass":"check"}});
    refused(flow, Reason::NobodyLooked, Some("early"));
}

#[test]
fn proof_needs_earlier_work() {
    let mut flow = with("/start", json!("early"));
    flow["steps"]["early"] = json!({"do":"Review.","minutes":1,"proves":["SPEC"],
        "good":"pass","next":{"pass":"work"}});
    refused(flow, Reason::NoWork, Some("early"));
}

#[test]
fn every_way_is_known_and_ends() {
    for (path, value, at) in [
        ("/start", json!("nowhere"), "nowhere"),
        ("/start", json!("decide"), "decide"),
        ("/steps/work/next/ok", json!("nowhere"), "work"),
        ("/steps/second/else", json!("person"), "second"),
        ("/steps/review/not", json!(["review"]), "review"),
        ("/steps/review/not", json!(["nobody"]), "review"),
        ("/steps/review/good", json!("fine"), "review"),
        ("/flags", json!({}), "check"),
    ] {
        refused(with(path, value), Reason::Unknown, Some(at));
    }
    let lost = json!({"do":"x","minutes":1,"next":{"ok":"decide"}});
    refused(with("/steps/lost", lost), Reason::Unreachable, Some("lost"));
    // A question to a person is not an end.
    let mut flow = with(
        "/steps/stuck",
        json!({"do":"x","minutes":1,"next":{"ask":"person","again":"stuck"}}),
    );
    flow["steps"]["work"]["next"]["stuck"] = json!("stuck");
    refused(flow, Reason::DeadEnd, Some("stuck"));
    // Two skipped steps that point to each other never end.
    let mut flow = with("/steps/second/else", json!("third"));
    flow["steps"]["third"] =
        json!({"do":"x","minutes":1,"when":"flagged","else":"second","next":{"ok":"decide"}});
    refused(flow, Reason::DeadEnd, Some("second"));
}

#[test]
fn somebody_looks_for_flags_in_the_newest_work() {
    refused(
        with("/steps/check/flags", json!(null)),
        Reason::NobodyLooked,
        Some("second"),
    );
    // New work after the look: the old answer does not count.
    let mut flow = with(
        "/steps/polish",
        json!({"do":"x","minutes":1,"makes":"artifact","next":{"ok":"decide"}}),
    );
    flow["steps"]["second"]["next"]["polish"] = json!("polish");
    refused(flow.clone(), Reason::NobodyLooked, Some("polish"));
    // Unless the step that makes it also looks.
    flow["steps"]["polish"]["flags"] = json!(true);
    Flow::parse(&flow).unwrap();
}

use deliver_core::types::*;
use proptest::prelude::*;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, json};
use std::{fmt::Debug, str::FromStr};

fn round_trip<T>(v: T)
where
    T: Debug + PartialEq + Serialize + DeserializeOwned + ToString + FromStr<Err = TypeError>,
{
    assert_eq!(v.to_string().parse::<T>().unwrap(), v);
    assert_eq!(
        serde_json::from_str::<T>(&serde_json::to_string(&v).unwrap()).unwrap(),
        v
    );
}
fn strings<T>(values: &str)
where
    T: Debug + PartialEq + Serialize + DeserializeOwned + ToString + FromStr<Err = TypeError>,
{
    for s in values.split_whitespace() {
        let v = s.parse::<T>().unwrap();
        assert_eq!(v.to_string(), s);
        assert_eq!(serde_json::to_value(&v).unwrap(), json!(s));
        round_trip(v);
    }
    invalid::<T>("unknown");
}
fn invalid<T: FromStr<Err = TypeError> + DeserializeOwned>(s: &str) {
    assert!(s.parse::<T>().is_err(), "accepted {s}");
    assert!(
        serde_json::from_value::<T>(json!(s)).is_err(),
        "deserialized {s}"
    );
}

// REQ-DLV-003 / AC-DLV-003 and REQ-DLV-007 / AC-DLV-007.
#[test]
fn ac_dlv_003_valid_shapes() {
    invalid::<AcKey>("REQ-001");
    for s in [
        "REQ-0", "REQ-000", "REQ-abc", "req-001", "REQ-01", "REQ-+01", "REQ-001 ",
    ] {
        invalid::<ReqKey>(s);
    }
    strings::<RefKey>("REF-001");
    strings::<SpecKey>("SPEC-001");
    strings::<ReqKey>("REQ-001 REQ-0001");
    strings::<AcKey>("AC-001");
    strings::<TaskKey>("TASK-001");
    strings::<AttKey>("ATT-001");
    strings::<AtnKey>("ATN-001");
    strings::<GrtKey>("GRT-001");
    strings::<WhKey>("WH-001");
    assert!("GRT-999".parse::<GrtKey>().unwrap() < "GRT-1000".parse().unwrap());

    let id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    strings::<ProjectId>(id);
    strings::<RefId>(id);
    strings::<SpecId>(id);
    strings::<SpecRevisionId>(id);
    strings::<RequirementId>(id);
    strings::<CriterionId>(id);
    strings::<TaskId>(id);
    strings::<AttestationId>(id);
    strings::<AttentionId>(id);
    strings::<GrantId>(id);
    strings::<WebhookId>(id);
    for s in [
        &id[1..],
        &format!("{id}0"),
        &id.to_lowercase(),
        &format!("8{}", &id[1..]),
    ] {
        invalid::<TaskId>(s);
    }
    for bad in ['I', 'L', 'O', 'U', '-'] {
        invalid::<TaskId>(&format!("{}{bad}", &id[..25]));
    }

    strings::<Timestamp>("2024-02-29T23:59:59.123Z");
    for suffix in [
        "Z",
        ".12Z",
        ".1234Z",
        ".123456Z",
        ".123456789Z",
        ".123+00:00",
        ".123",
        ".123z",
    ] {
        invalid::<Timestamp>(&format!("2024-02-29T23:59:59{suffix}"));
    }
    invalid::<Timestamp>("2023-02-29T23:59:59.123Z");

    strings::<SpecStatus>("DRAFT APPROVED SUPERSEDED");
    strings::<CriterionKind>("SPEC DETERMINISTIC EVAL HUMAN");
    strings::<RiskLevel>("low medium high");
    strings::<TaskState>(
        "DRAFT READY DISPATCHED IN_PROGRESS SUBMITTED EVALUATING NEEDS_ATTENTION DELIVERED REJECTED CANCELED",
    );
    strings::<AttestationStatus>("PASS FAIL BORDERLINE");
    strings::<AttentionReason>(
        "LOW_RISK_REQUIRED HUMAN_CRITERION GATE_FAILED EVAL_BORDERLINE MISSING_EVIDENCE STALE_EVIDENCE AMBIGUITY_FLAGGED SPEC_DRIFT",
    );
    strings::<AttentionStatus>("OPEN RESOLVED");
    strings::<AttentionDecision>("APPROVE REQUEST_REVISION REJECT REPIN_SPEC CANCEL");
    strings::<GrantMode>("AUTO HUMAN_APPROVED HUMAN_OVERRIDE");
    strings::<ActorSource>("cli mcp http web system");
    strings::<WebhookStatus>("PENDING DELIVERING SENT DEAD");
    assert!("low".parse::<RiskLevel>().unwrap() < "medium".parse().unwrap());
    assert!("medium".parse::<RiskLevel>().unwrap() < "high".parse().unwrap());
    invalid::<RiskLevel>("LOW");

    let ac: AcKey = "AC-001".parse().unwrap();
    assert!(AcSet::new(vec![]).is_err());
    assert!(AcSet::new(vec![ac.clone(), ac.clone()]).is_err());
    for v in [
        json!([]),
        json!(["AC-001", "AC-001"]),
        json!(["AC-001", "AC-0001"]),
        json!(["REQ-001"]),
    ] {
        assert!(serde_json::from_value::<AcSet>(v).is_err());
    }
    let set = AcSet::new(vec!["AC-1000".parse().unwrap(), ac]).unwrap();
    assert_eq!(
        serde_json::to_value(&set).unwrap(),
        json!(["AC-001", "AC-1000"])
    );
    round_trip(set);

    for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1, 1.1] {
        assert!(Threshold::new(v).is_err());
        assert!(serde_json::from_value::<Threshold>(json!(v)).is_err());
    }
    let zero = Threshold::new(0.0).unwrap();
    let one = Threshold::new(1.0).unwrap();
    round_trip(zero);
    round_trip(one);
    assert!(Band::new(zero, Some(one)).is_err());
    assert!(serde_json::from_value::<Band>(json!({"threshold":0,"borderline_min":1})).is_err());
    round_trip(Band::new(one, Some(one)).unwrap());
    round_trip(Band::new(one, Some(zero)).unwrap());

    use CriterionKind::*;
    assert!(CriterionRule::new(Eval, None, None, Map::new()).is_err());
    assert!(CriterionRule::new(Eval, Some(zero), Some(one), Map::new()).is_err());
    for k in [Spec, Deterministic, Human] {
        round_trip(CriterionRule::new(k, None, None, Map::new()).unwrap());
        assert!(CriterionRule::new(k, Some(one), None, Map::new()).is_err());
        assert!(CriterionRule::new(k, None, Some(zero), Map::new()).is_err());
    }
    round_trip(CriterionRule::new(Eval, Some(one), None, Map::new()).unwrap());
    let wire =
        json!({"kind":"EVAL","threshold":0.5,"borderline_min":0.5,"rule_json":{"nested":[true]}});
    let rule = serde_json::from_value::<CriterionRule>(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(&rule).unwrap(), wire);
    round_trip(rule);
    for (field, value) in [
        ("threshold", json!(null)),
        ("threshold", json!(2)),
        ("borderline_min", json!(0.6)),
        ("kind", json!("SPEC")),
        ("rule_json", json!([])),
        ("rule_json", json!(null)),
        ("rule_json", json!("{}")),
    ] {
        let mut bad = wire.clone();
        bad[field] = value;
        assert!(serde_json::from_value::<CriterionRule>(bad).is_err());
    }
}

proptest! {
    #[test]
    fn grant_key_order(a in 1..=u64::MAX, b in 1..=u64::MAX) {
        let key = |n| format!("GRT-{n:03}").parse::<GrtKey>().unwrap();
        prop_assert_eq!(key(a).cmp(&key(b)), a.cmp(&b));
    }
}

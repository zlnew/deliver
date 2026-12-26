use novalit_core::types::*;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::json;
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
        let wire = serde_json::to_string(s).unwrap();
        let decoded: T = serde_json::from_str(&wire).unwrap();
        assert_eq!(serde_json::to_string(&decoded).unwrap(), wire);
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
    strings::<SpecKey>("SPEC-001");
    strings::<ReqKey>("REQ-001 REQ-999 REQ-1000 REQ-12345");
    invalid::<ReqKey>("REQ-1");
    invalid::<ReqKey>("REQ-0001");
    strings::<AcKey>("AC-001");
    strings::<TaskKey>("TASK-001");
    strings::<AttKey>("ATT-001");
    strings::<AtnKey>("ATN-001");
    strings::<GrtKey>("GRT-001");
    strings::<WhKey>("WH-001");
    assert!("GRT-999".parse::<GrtKey>().unwrap() < "GRT-1000".parse().unwrap());

    let id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    strings::<ProjectId>(id);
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
    strings::<CriterionKind>("PROOF HUMAN");
    strings::<TaskState>("OPEN NEEDS_ATTENTION DELIVERED REJECTED CANCELED");
    strings::<AttestationStatus>("PASS FAIL");
    strings::<AttentionReason>("HUMAN_CRITERION SPEC_DRIFT");
    for old in [
        "LOW_RISK_REQUIRED",
        "EVAL_BORDERLINE",
        "AMBIGUITY_FLAGGED",
        "TRIES_USED",
        "FLAG_NOT_ALLOWED",
    ] {
        invalid::<AttentionReason>(old);
    }
    strings::<AttentionStatus>("OPEN RESOLVED");
    strings::<AttentionDecision>("APPROVE REQUEST_REVISION REJECT REPIN_SPEC CANCEL");
    strings::<GrantMode>("AUTO HUMAN_APPROVED HUMAN_OVERRIDE");
    strings::<ActorSource>("cli mcp http web system");
    strings::<WebhookStatus>("PENDING DELIVERING SENT DEAD");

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
}

#[test]
fn ac_keys_reject_excess_padding() {
    invalid::<AcKey>("AC-0001");
}

#[test]
fn oversized_counters_keep_numeric_order() {
    let huge = format!("REQ-1{}", "0".repeat(4096));
    strings::<ReqKey>(&huge);
    assert!("REQ-9999".parse::<ReqKey>().unwrap() < huge.parse().unwrap());
}

#[test]
fn timestamps_reject_leap_seconds() {
    for date in ["2016-12-31", "2024-02-29", "2024-06-30"] {
        strings::<Timestamp>(&format!("{date}T23:59:59.000Z"));
        invalid::<Timestamp>(&format!("{date}T23:59:60.000Z"));
    }
}

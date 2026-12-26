use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use novalit_core::{
    canonical::{
        Sha256Hex, canonical_digest, canonicalize, parse_strict, request_digest, sha256_hex,
    },
    cursor::{Binding, Cursor, decode, encode},
};
use proptest::prelude::*;
use serde_json::json;

#[test]
fn ac_dlv_018_vectors() {
    // RFC 8785 §§3.2.2–3 and Appendix B, adapted and checked with Node:
    // join JSON.stringify(key):JSON.stringify(value) in Object.keys().sort()
    // order (UTF-16, so 😀 precedes ～); JSON.stringify for scalar arrays.
    // JCS rounds integers beyond the safe range to binary64, like JS.
    for (input, expected) in [
        (
            r#"{"\u20ac":1,"\r":2,"\ufb33":3,"1":4,"\ud83d\ude00":5,"\u0080":6,"\u00f6":7,"\uff5e":8}"#,
            "{\"\\r\":2,\"1\":4,\"\u{80}\":6,\"ö\":7,\"€\":1,\"😀\":5,\"דּ\":3,\"～\":8}",
        ),
        (
            "[-0,-0.0,333333333.33333329,1e30,4.50,2e-3,1e-27,-1e-27,1E2,9007199254740993,5e-324,1.7976931348623157e308]",
            "[0,0,333333333.3333333,1e+30,4.5,0.002,1e-27,-1e-27,100,9007199254740992,5e-324,1.7976931348623157e+308]",
        ),
        (
            r#"["\u000F\n\"\\\/\ud83d\ude00"]"#,
            r#"["\u000f\n\"\\/😀"]"#,
        ),
    ] {
        let value = parse_strict(input.as_bytes()).unwrap();
        assert_eq!(canonicalize(&value).unwrap(), expected.as_bytes());
        assert_eq!(
            canonical_digest(&value).unwrap(),
            sha256_hex(expected.as_bytes())
        );
    }
    for bad in [
        &b"\xff\xfe"[..],
        b"\xef\xbb\xbf{}",
        b"true false",
        b"[]x",
        b"1e999",
        b"NaN",
        b"Infinity",
        b"-Infinity",
        br#"{"a":1,"\u0061":2}"#,
        br#"{"x":{"a":0,"a":1}}"#,
        br#"[{"a":1,"a":2}]"#,
        br#""\ud800""#,
        b"[1,]",
        b"01",
        b"[1 2]",
        b"{}{}",
        b"+1",
        b"1.",
        b"1e",
        b"",
    ] {
        assert!(parse_strict(bad).is_err(), "{bad:?}");
    }
    request_vectors();
    cursor_vectors();
}

fn request_vectors() {
    // Node canonical tuples as above, then printf %s '<tuple>' | sha256sum:
    // [{},null,"local","http"]
    // [{"task":"T-001"},{"a":"ö","z":1e+30},"me","cli"]
    let path = json!({"task":"T-001"});
    let body = json!({"z":1e30,"a":"ö"});
    let digest = request_digest(&path, &body, "me", "cli").unwrap();
    assert_eq!(
        digest.as_str(),
        "a3dce188d20067ca450c9835ab5384f3ecddfd95cc6622c5459a6ce8d6575e1c"
    );
    assert_eq!(
        request_digest(&json!({}), &json!(null), "local", "http")
            .unwrap()
            .as_str(),
        "f5488a1e6cd74680f66da0ce21fb0ce5d1312200656dc4c6a91c35ca400c086a"
    );
    assert_eq!(digest.as_str().parse::<Sha256Hex>().unwrap(), digest);
    for bad in [
        "A".repeat(64),
        "g".repeat(64),
        "0".repeat(63),
        "0".repeat(65),
    ] {
        assert!(bad.parse::<Sha256Hex>().is_err());
    }
    for changed in [
        request_digest(&json!({}), &body, "me", "cli"),
        request_digest(&path, &json!({}), "me", "cli"),
        request_digest(&path, &body, "you", "cli"),
        request_digest(&path, &body, "me", "web"),
    ] {
        assert_ne!(changed.unwrap(), digest);
    }
}

const ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
fn cursor_vectors() {
    let binding = Binding {
        project: Some("demo"),
        path: "/tasks",
        filters: &json!({"z":2,"a":true}),
    };
    let cursor = Cursor::new(binding, ID).unwrap();
    // Node Buffer.from(canonicalTuple).toString('base64url').
    let tuple = r#"[1,"demo","/tasks",{"a":true,"z":2},"01ARZ3NDEKTSV4RRFFQ69G5FAV"]"#;
    let token =
        "WzEsImRlbW8iLCIvdGFza3MiLHsiYSI6dHJ1ZSwieiI6Mn0sIjAxQVJaM05ERUtUU1Y0UlJGRlE2OUc1RkFWIl0";
    assert_eq!(encode(&cursor), token);
    assert_eq!(decode(token, binding).unwrap(), cursor);
    for other in [
        Binding {
            project: None,
            ..binding
        },
        Binding {
            path: "/other",
            ..binding
        },
        Binding {
            filters: &json!({}),
            ..binding
        },
    ] {
        assert!(decode(token, other).is_err());
    }
    let next = Cursor::new(binding, "01ARZ3NDEKTSV4RRFFQ69G5FAW").unwrap();
    assert_ne!(encode(&next), token);
    for invalid in ["Demo", "a_b", "", &"a".repeat(64)] {
        assert!(
            Cursor::new(
                Binding {
                    project: Some(invalid),
                    ..binding
                },
                ID
            )
            .is_err()
        );
    }
    for (from, to) in [
        ("[1", "[2"),
        ("[1", r#"["1""#),
        ("[1", "[1.0"),
        ("[1", "[ 1"),
        ("demo", "other"),
        ("demo", "Demo"),
        (r#""demo""#, "1"),
        ("/tasks", "/other"),
        (r#""/tasks""#, "null"),
        ("/tasks", r#"\u002Ftasks"#),
        ("true", "false"),
        (r#"{"a":true,"z":2}"#, "[]"),
        (r#""a":true,"z":2"#, r#""z":2,"a":true"#),
        (r#""z":2"#, r#""z":2,"z":2"#),
        ("01AR", "81AR"),
        ("01AR", "01aR"),
        (ID, "short"),
        (&format!("\"{ID}\""), "0"),
        ("]", ",0]"),
    ] {
        assert!(
            decode(&URL_SAFE_NO_PAD.encode(tuple.replace(from, to)), binding).is_err(),
            "{from} -> {to}"
        );
    }
    for bad in [
        format!("{token}="),
        format!("+{token}"),
        format!("/{token}"),
        token[..token.len() - 1].into(),
        token[1..].into(),
        URL_SAFE_NO_PAD.encode([255]),
        URL_SAFE_NO_PAD.encode("{}"),
        URL_SAFE_NO_PAD.encode("[1]"),
    ] {
        assert!(decode(&bad, binding).is_err());
    }
}

proptest! {
    #[test]
    fn round_trip(
        project in prop::option::of("[a-z][a-z0-9-]{0,62}"),
        path in "/[a-z]+",
        q in ".*",
        id in "[0-7][0-9A-HJKMNP-TV-Z]{25}",
    ) {
        let binding = Binding { project: project.as_deref(), path: &path, filters: &json!({"q":q}) };
        let cursor = Cursor::new(binding, &id).unwrap();
        prop_assert_eq!(decode(&encode(&cursor), binding).unwrap(), cursor);
    }
}

// AC-DLV-014 (REQ-DLV-014): independent grant-chain vectors. The canonical
// JSON literals below are hand-written in RFC 8785 key order and their
// SHA-256 digests were produced independently of the code under test, e.g.
//   printf %s '<literal>' | sha256sum
// Never recompute these expectations with grant_hash.
#[test]
fn ac_dlv_014_chain_vectors() {
    use novalit_core::{
        canonical::Sha256Hex,
        grant::{
            AttestationBinding, BrokenReason, Grant, grant_canonical_value, grant_hash,
            verify_through, verify_tip, verify_to_tip,
        },
        types::{AttestationId, GrantMode, GrtKey},
    };
    use std::str::FromStr;

    fn p<T>(s: &str) -> T
    where
        T: FromStr,
        <T as FromStr>::Err: std::fmt::Debug,
    {
        s.parse().unwrap()
    }
    fn hash(s: &str) -> Sha256Hex {
        s.parse().unwrap()
    }
    fn binding(att: &str, task: &str, spec: &str, artifact_hash: &str) -> AttestationBinding {
        AttestationBinding {
            attestation_id: p(att),
            task_id: p(task),
            spec_rev_id: p(spec),
            artifact_hash: hash(artifact_hash),
        }
    }
    const PROJECT: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const A64: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B64: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const C64: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const H1: &str = "b02bc4ad3c4e673a8c2dff4fddb887dcabb30faddffe5c4e7543265c2327eed8";
    const H2: &str = "cfdaffb23d482512e38a3e4bd104f4f2830ee8179fd0744f94a7774454212281";
    const H3: &str = "02b9c603302c53f368bed3c52c22d73da080f043074dea7db8ce12549edfdbdd";

    // Hand-written canonical bytes (RFC 8785 sorted keys, nulls included).
    // Grant 1 input deliberately lists attestation ids unsorted and
    // duplicated; the canonical array is sorted and unique.
    const G1_JSON: &str = concat!(
        "{\"approved_by\":null,\"artifact_hash\":\"",
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "\",\"artifact_uri\":\"artifact.tar.gz\",\"attestation_ids\":[",
        "\"01ARZ3NDEKTSV4RRFFQ69G5FDV\",\"01ARZ3NDEKTSV4RRFFQ69G5FDW\"],",
        "\"grant_key\":\"GRT-001\",\"id\":\"01ARZ3NDEKTSV4RRFFQ69G5FAW\",",
        "\"issued_at\":\"2026-12-19T14:00:00.000Z\",\"mode\":\"AUTO\",",
        "\"override_reasons_json\":null,\"prev_hash\":\"GENESIS\",",
        "\"project_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FAV\",",
        "\"spec_rev_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FCV\",",
        "\"task_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FBV\"}"
    );
    const G2_JSON: &str = concat!(
        "{\"approved_by\":\"owner\",\"artifact_hash\":\"",
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "\",\"artifact_uri\":\"artifact.tar.gz\",\"attestation_ids\":[",
        "\"01ARZ3NDEKTSV4RRFFQ69G5FDX\"],\"grant_key\":\"GRT-002\",",
        "\"id\":\"01ARZ3NDEKTSV4RRFFQ69G5FAX\",",
        "\"issued_at\":\"2026-12-19T14:00:01.000Z\",\"mode\":\"HUMAN_APPROVED\",",
        "\"override_reasons_json\":null,",
        "\"prev_hash\":\"b02bc4ad3c4e673a8c2dff4fddb887dcabb30faddffe5c4e7543265c2327eed8\",",
        "\"project_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FAV\",",
        "\"spec_rev_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FCW\",",
        "\"task_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FBW\"}"
    );
    const G3_JSON: &str = concat!(
        "{\"approved_by\":\"owner\",\"artifact_hash\":\"",
        "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        "\",\"artifact_uri\":\"artifact.tar.gz\",\"attestation_ids\":[",
        "\"01ARZ3NDEKTSV4RRFFQ69G5FDY\"],\"grant_key\":\"GRT-003\",",
        "\"id\":\"01ARZ3NDEKTSV4RRFFQ69G5FAY\",",
        "\"issued_at\":\"2026-12-19T14:00:02.000Z\",\"mode\":\"HUMAN_OVERRIDE\",",
        "\"override_reasons_json\":[{\"ac_key\":\"AC-001\",\"code\":\"GATE_FAILED\",",
        "\"detail\":\"gate failed\"}],",
        "\"prev_hash\":\"cfdaffb23d482512e38a3e4bd104f4f2830ee8179fd0744f94a7774454212281\",",
        "\"project_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FAV\",",
        "\"spec_rev_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FCX\",",
        "\"task_id\":\"01ARZ3NDEKTSV4RRFFQ69G5FBX\"}"
    );

    let g1 = Grant {
        id: p("01ARZ3NDEKTSV4RRFFQ69G5FAW"),
        project_id: p(PROJECT),
        grant_key: p("GRT-001"),
        task_id: p("01ARZ3NDEKTSV4RRFFQ69G5FBV"),
        spec_rev_id: p("01ARZ3NDEKTSV4RRFFQ69G5FCV"),
        artifact_uri: "artifact.tar.gz".into(),
        artifact_hash: hash(A64),
        // Unsorted with a duplicate on purpose.
        attestation_ids: vec![
            p("01ARZ3NDEKTSV4RRFFQ69G5FDW"),
            p("01ARZ3NDEKTSV4RRFFQ69G5FDV"),
            p("01ARZ3NDEKTSV4RRFFQ69G5FDW"),
        ],
        mode: GrantMode::Auto,
        override_reasons: None,
        approved_by: None,
        prev_hash: "GENESIS".into(),
        grant_hash: hash(H1),
        issued_at: p("2026-12-19T14:00:00.000Z"),
    };
    let g2 = Grant {
        id: p("01ARZ3NDEKTSV4RRFFQ69G5FAX"),
        project_id: p(PROJECT),
        grant_key: p("GRT-002"),
        task_id: p("01ARZ3NDEKTSV4RRFFQ69G5FBW"),
        spec_rev_id: p("01ARZ3NDEKTSV4RRFFQ69G5FCW"),
        artifact_uri: "artifact.tar.gz".into(),
        artifact_hash: hash(B64),
        attestation_ids: vec![p("01ARZ3NDEKTSV4RRFFQ69G5FDX")],
        mode: GrantMode::HumanApproved,
        override_reasons: None,
        approved_by: Some("owner".into()),
        prev_hash: H1.into(),
        grant_hash: hash(H2),
        issued_at: p("2026-12-19T14:00:01.000Z"),
    };
    let g3 = Grant {
        id: p("01ARZ3NDEKTSV4RRFFQ69G5FAY"),
        project_id: p(PROJECT),
        grant_key: p("GRT-003"),
        task_id: p("01ARZ3NDEKTSV4RRFFQ69G5FBX"),
        spec_rev_id: p("01ARZ3NDEKTSV4RRFFQ69G5FCX"),
        artifact_uri: "artifact.tar.gz".into(),
        artifact_hash: hash(C64),
        attestation_ids: vec![p("01ARZ3NDEKTSV4RRFFQ69G5FDY")],
        mode: GrantMode::HumanOverride,
        override_reasons: Some(serde_json::json!([
            {"code": "GATE_FAILED", "detail": "gate failed", "ac_key": "AC-001"}
        ])),
        approved_by: Some("owner".into()),
        prev_hash: H2.into(),
        grant_hash: hash(H3),
        issued_at: p("2026-12-19T14:00:02.000Z"),
    };

    // Independent bytes and digests for every mode.
    for (grant, literal, digest) in [(&g1, G1_JSON, H1), (&g2, G2_JSON, H2), (&g3, G3_JSON, H3)] {
        assert_eq!(
            canonicalize(&grant_canonical_value(grant)).unwrap(),
            literal.as_bytes()
        );
        assert_eq!(grant_hash(grant).unwrap().as_str(), digest);
        assert_eq!(grant.grant_hash.as_str(), digest);
    }

    let bindings = vec![
        binding(
            "01ARZ3NDEKTSV4RRFFQ69G5FDV",
            "01ARZ3NDEKTSV4RRFFQ69G5FBV",
            "01ARZ3NDEKTSV4RRFFQ69G5FCV",
            A64,
        ),
        binding(
            "01ARZ3NDEKTSV4RRFFQ69G5FDW",
            "01ARZ3NDEKTSV4RRFFQ69G5FBV",
            "01ARZ3NDEKTSV4RRFFQ69G5FCV",
            A64,
        ),
        binding(
            "01ARZ3NDEKTSV4RRFFQ69G5FDX",
            "01ARZ3NDEKTSV4RRFFQ69G5FBW",
            "01ARZ3NDEKTSV4RRFFQ69G5FCW",
            B64,
        ),
        binding(
            "01ARZ3NDEKTSV4RRFFQ69G5FDY",
            "01ARZ3NDEKTSV4RRFFQ69G5FBX",
            "01ARZ3NDEKTSV4RRFFQ69G5FCX",
            C64,
        ),
    ];
    let chain = vec![g1.clone(), g2.clone(), g3.clone()];

    // Happy paths: through a requested key, through an explicit counter
    // tip, and through the tip derived from the chain itself.
    assert_eq!(
        verify_through(&chain, &bindings, &p::<GrtKey>("GRT-002"))
            .unwrap()
            .verified_count,
        2
    );
    assert_eq!(
        verify_tip(&chain, &bindings, &p::<GrtKey>("GRT-003"))
            .unwrap()
            .verified_count,
        3
    );
    let derived = verify_to_tip(&chain, &bindings).unwrap();
    assert_eq!(derived.verified_count, 3);
    assert_eq!(derived.tip, p::<GrtKey>("GRT-003"));

    // Altered proof set: first broken key is the altered grant.
    let mut altered = chain.clone();
    altered[1].attestation_ids = vec![p("01ARZ3NDEKTSV4RRFFQ69G5FDV")];
    let broken = verify_to_tip(&altered, &bindings).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-002")));
    assert_eq!(broken.reason, BrokenReason::DigestMismatch);

    // Altered mode.
    let mut altered = chain.clone();
    altered[0].mode = GrantMode::HumanApproved;
    let broken = verify_to_tip(&altered, &bindings).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-001")));
    assert_eq!(broken.reason, BrokenReason::DigestMismatch);

    // Altered override reasons.
    let mut altered = chain.clone();
    altered[2].override_reasons =
        Some(serde_json::json!([{"code": "SPEC_DRIFT", "detail": "drift"}]));
    let broken = verify_to_tip(&altered, &bindings).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-003")));
    assert_eq!(broken.reason, BrokenReason::DigestMismatch);

    // Broken previous link.
    let mut altered = chain.clone();
    altered[1].prev_hash = "0".repeat(64);
    let broken = verify_to_tip(&altered, &bindings).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-002")));
    assert_eq!(broken.reason, BrokenReason::BrokenPreviousLink);

    // Bad genesis.
    let mut altered = chain.clone();
    altered[0].prev_hash = "NOT-GENESIS".into();
    let broken = verify_to_tip(&altered, &bindings).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-001")));
    assert_eq!(broken.reason, BrokenReason::BadGenesis);

    // Missing link (gap): GRT-002 removed.
    let gapped = vec![g1.clone(), g3.clone()];
    let broken = verify_tip(&gapped, &bindings, &p::<GrtKey>("GRT-003")).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-002")));
    assert_eq!(
        broken.reason,
        BrokenReason::MissingLink {
            expected: p::<GrtKey>("GRT-002")
        }
    );

    // Missing tip / requested key absent.
    let broken = verify_tip(&chain, &bindings, &p::<GrtKey>("GRT-004")).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-004")));
    assert_eq!(
        broken.reason,
        BrokenReason::MissingTip {
            tip: Some(p::<GrtKey>("GRT-004"))
        }
    );
    let broken = verify_through(&chain, &bindings, &p::<GrtKey>("GRT-009")).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-009")));
    assert_eq!(
        broken.reason,
        BrokenReason::RequestedKeyAbsent {
            key: p::<GrtKey>("GRT-009")
        }
    );
    let broken = verify_to_tip(&[], &bindings).unwrap_err();
    assert_eq!(broken.grant_key, None);
    assert_eq!(broken.reason, BrokenReason::MissingTip { tip: None });

    // Proof bindings: wrong task on a bound attestation, then missing.
    let mut wrong = bindings.clone();
    wrong[0].task_id = p("01ARZ3NDEKTSV4RRFFQ69G5FBX");
    let broken = verify_to_tip(&chain, &wrong).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-001")));
    assert_eq!(
        broken.reason,
        BrokenReason::ProofBindingMismatch {
            attestation_id: p::<AttestationId>("01ARZ3NDEKTSV4RRFFQ69G5FDV")
        }
    );
    let short: Vec<AttestationBinding> = bindings
        .iter()
        .filter(|b| b.attestation_id.to_string() != "01ARZ3NDEKTSV4RRFFQ69G5FDV")
        .cloned()
        .collect();
    let broken = verify_to_tip(&chain, &short).unwrap_err();
    assert_eq!(broken.grant_key, Some(p::<GrtKey>("GRT-001")));
    assert_eq!(
        broken.reason,
        BrokenReason::ProofBindingMissing {
            attestation_id: p::<AttestationId>("01ARZ3NDEKTSV4RRFFQ69G5FDV")
        }
    );

    // Numeric (never lexical) ordering: GRT-999 -> GRT-1000. Fixtures for
    // the long chain are sealed with grant_hash; independence of the digest
    // itself is pinned by the literals above, and a lexical sort would put
    // GRT-1000 before GRT-999 and break the link.
    fn numbered(n: usize) -> String {
        format!("01ARZ3NDEK{:016}", n)
    }
    let mut long_chain: Vec<Grant> = Vec::new();
    let mut long_bindings: Vec<AttestationBinding> = Vec::new();
    let mut prev = "GENESIS".to_string();
    for i in 1..=1000usize {
        let artifact = format!("{:064x}", i);
        let mut grant = Grant {
            id: p(&numbered(100_000 + i)),
            project_id: p(PROJECT),
            grant_key: p(&format!("GRT-{i:03}")),
            task_id: p(&numbered(200_000 + i)),
            spec_rev_id: p(&numbered(300_000 + i)),
            artifact_uri: "artifact.tar.gz".into(),
            artifact_hash: hash(&artifact),
            attestation_ids: vec![p(&numbered(400_000 + i))],
            mode: GrantMode::Auto,
            override_reasons: None,
            approved_by: None,
            prev_hash: prev.clone(),
            grant_hash: hash(&"0".repeat(64)),
            issued_at: p("2026-12-19T14:00:00.000Z"),
        };
        grant.grant_hash = grant_hash(&grant).unwrap();
        prev = grant.grant_hash.to_string();
        long_bindings.push(AttestationBinding {
            attestation_id: grant.attestation_ids[0].clone(),
            task_id: grant.task_id.clone(),
            spec_rev_id: grant.spec_rev_id.clone(),
            artifact_hash: grant.artifact_hash.clone(),
        });
        long_chain.push(grant);
    }
    let verified = verify_tip(&long_chain, &long_bindings, &p::<GrtKey>("GRT-1000")).unwrap();
    assert_eq!(verified.verified_count, 1000);
    assert_eq!(verified.tip, p::<GrtKey>("GRT-1000"));
}

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use deliver_core::{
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

use super::*;
use tower::ServiceExt;

#[tokio::test]
async fn ac_dlv_025_identity_only_http_and_strict_csp() {
    const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    // The policy never depends on what a manifest says.
    for marker in ["", r#""csp":"strict","#, r#""csp":"loose","#] {
        let json =
            format!(r#"{{{marker}"files":[{{"path":"index.html","size":1,"sha256":"a"}}]}}"#);
        let manifest: &'static Manifest = Box::leak(Box::new(serde_json::from_str(&json).unwrap()));
        let router = Router::new()
            .route("/", get(asset_handler).with_state(&manifest.files[0]))
            .layer(middleware::from_fn(api_headers));
        let req = Request::builder()
            .uri("/")
            .header(header::ACCEPT_ENCODING, "br,gzip,identity;q=0")
            .body(Body::empty())
            .unwrap();
        let res = router.oneshot(req).await.unwrap();
        assert_eq!(res.status(), 406);
        let h = res.headers();
        let policies: Vec<_> = h.get_all(header::CONTENT_SECURITY_POLICY).iter().collect();
        assert_eq!(policies, [CSP], "{marker}");
        assert!(!CSP.contains("blob:"));
        assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(h[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(h[header::VARY], "Accept-Encoding");
        assert_eq!(h[header::CACHE_CONTROL], "no-store");
        assert!(!h.contains_key(header::ETAG));
        assert_eq!(
            axum::body::to_bytes(res.into_body(), 100).await.unwrap(),
            "Not Acceptable\n"
        );
    }
}

#[test]
fn ac_dlv_025_encodings_with_and_without_variants() {
    let id = Some("identity");
    for (input, both, neither) in [
        ("", id, id),
        ("gzip, deflate, br", Some("br"), id),
        ("br;q=0.5, gzip", Some("gzip"), id),
        ("gzip;q=0.5, identity", id, id),
        ("*", Some("br"), id),
        ("br;q=0, *", Some("gzip"), id),
        ("identity;q=0", None, None),
        ("gzip, identity;q=0", Some("gzip"), None),
        ("*;q=0", None, None),
        ("*;q=0, identity", id, id),
        ("deflate", id, id),
        ("br;q=2, gzip;q=.5", id, id),
        ("br;q=0, BR, X-Gzip;q=0.001", Some("gzip"), id),
    ] {
        let mut h = HeaderMap::new();
        h.append(header::ACCEPT_ENCODING, input.parse().unwrap());
        assert_eq!(choose(&h, true, true), both, "{input}");
        assert_eq!(choose(&h, false, false), neither, "{input}");
    }
    let mut h = HeaderMap::new();
    assert_eq!(choose(&h, true, true), id);
    h.append(header::ACCEPT_ENCODING, "gzip".parse().unwrap());
    h.append(header::ACCEPT_ENCODING, "br".parse().unwrap());
    assert_eq!(choose(&h, true, true), Some("br"));
}

#[test]
fn ac_dlv_025_weak_list() {
    let mut h = HeaderMap::new();
    h.append(header::IF_NONE_MATCH, r#""a,b""#.parse().unwrap());
    h.append(header::IF_NONE_MATCH, r#"W/"tag""#.parse().unwrap());
    assert!(if_none_match_matches(&h, r#""tag""#));
    // §6.9: "one match is enough" and "A value that cannot be parsed does not match."
    for valid in [r#"bad, "tag""#, r#""tag", bad"#, r#""tag"oops, W/"tag""#] {
        h.insert(header::IF_NONE_MATCH, valid.parse().unwrap());
        assert!(if_none_match_matches(&h, r#""tag""#), "{valid}");
    }
    for invalid in [
        r#"*, "other""#,
        r#"W/ "tag""#,
        r#""tag"oops"#,
        r#"*, "tag""#,
    ] {
        h.insert(header::IF_NONE_MATCH, invalid.parse().unwrap());
        assert!(!if_none_match_matches(&h, r#""tag""#));
    }
}

#[test]
fn ac_dlv_025_chunks_and_cache_overrides() {
    let json = r#"{"files":[
        {"path":"assets/a-ABCDEFGH.js","size":1,"sha256":"a"},
        {"path":"assets/b-12345678.js","size":1,"sha256":"b"},
        {"path":"icons/192.png","size":1,"sha256":"c"},
        {"path":"icons/192.v3.png","size":1,"sha256":"d"},
        {"path":"index.html","size":1,"sha256":"e","cache":"immutable"},
        {"path":"sw.js","size":1,"sha256":"f","cache":"immutable"},
        {"path":"manifest.webmanifest","size":1,"sha256":"g","cache":"immutable"}
    ]}"#;
    let manifest: Manifest = serde_json::from_str(json).unwrap();
    let routes: Vec<_> = manifest
        .files
        .iter()
        .map(|f| (f.route(), f.immutable()))
        .collect();
    assert_eq!(
        routes,
        [
            ("/assets/a-ABCDEFGH.js".into(), true),
            ("/assets/b-12345678.js".into(), true),
            ("/icons/192.png".into(), false),
            ("/icons/192.v3.png".into(), true),
            ("/".into(), false),
            ("/sw.js".into(), false),
            ("/manifest.webmanifest".into(), false),
        ]
    );
}

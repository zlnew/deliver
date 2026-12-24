//! AC-DLV-025: embedded asset allowlist, caching, budgets, no-store API.
#[allow(dead_code)]
#[path = "support/serve.rs"]
mod support;

use deliver_server::{SseConfig, UiMode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use support::*;
use tokio::time::timeout;

#[test]
fn ac_dlv_025_build_manifest() {
    let ui = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ui");
    assert!(
        std::process::Command::new("node")
            .arg("ci/check-dist.mjs")
            .current_dir(ui.parent().unwrap())
            .status()
            .unwrap()
            .success()
    );
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn etag_of(bytes: &[u8]) -> String {
    format!("\"{}\"", sha256_hex(bytes))
}

struct ManifestEntry {
    path: String,
    bytes: Vec<u8>,
}

// The manifest as served: discovered from / through the hashed links in
// index.html, plus the fixed routes. Independent oracle: hashes are
// recomputed here with sha2 directly from the served bytes.
async fn fetch(client: &reqwest::Client, url: &str) -> reqwest::Response {
    timeout(Duration::from_secs(10), client.get(url).send())
        .await
        .expect("timeout")
        .unwrap()
}

async fn fetch_auth(client: &reqwest::Client, url: &str) -> reqwest::Response {
    timeout(
        Duration::from_secs(10),
        client.get(url).bearer_auth(TOKEN).send(),
    )
    .await
    .expect("timeout")
    .unwrap()
}

fn assert_no_store(res: &reqwest::Response, label: &str) {
    assert_eq!(
        res.headers()
            .get("cache-control")
            .map(|v| v.to_str().unwrap()),
        Some("no-store"),
        "{label} cache-control: {:?}",
        res.headers()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn ac_dlv_025_allowlist() {
    timeout(Duration::from_secs(60), scenario()).await.unwrap();
}

fn security(res: &reqwest::Response) {
    let h = res.headers();
    let manifest: Value =
        serde_json::from_str(include_str!("../../../ui/dist/manifest.json")).unwrap();
    if manifest["csp"] == "strict" {
        assert_eq!(
            h["content-security-policy"],
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        );
    } else {
        assert!(!h.contains_key("content-security-policy"));
    }
    assert_eq!(h["x-content-type-options"], "nosniff");
    assert_eq!(h["referrer-policy"], "no-referrer");
}

#[tokio::test]
async fn ac_dlv_025_encoding() {
    let (_dir, _path, store) = temp_db();
    let server = launch(store).await;
    let client = http_client();
    let get = || client.get(format!("{}/", server.base));
    let plain = get().send().await.unwrap();
    let identity = plain.headers()["etag"].clone();
    for encoding in ["gzip", "br"] {
        let request = || get().header("Accept-Encoding", encoding);
        let res = request()
            .header("If-None-Match", &identity)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        let tag = res.headers()["etag"].clone();
        assert_ne!(tag, identity);
        assert_eq!(res.headers()["content-encoding"], encoding);
        assert_eq!(res.headers()["vary"], "Accept-Encoding");
        assert_eq!(res.headers()["content-type"], "text/html; charset=utf-8");
        assert_eq!(tag, etag_of(&res.bytes().await.unwrap()));
        for condition in [
            "*".to_owned(),
            format!("W/{}", tag.to_str().unwrap()),
            format!("\"other\", {}", tag.to_str().unwrap()),
        ] {
            let res = request()
                .header("If-None-Match", condition)
                .send()
                .await
                .unwrap();
            assert_eq!(res.status(), 304);
            security(&res);
            assert_eq!(res.headers()["vary"], "Accept-Encoding");
            assert_eq!(res.headers()["cache-control"], "no-cache");
            assert_eq!(res.headers()["etag"], tag);
            for h in ["content-encoding", "content-type"] {
                assert!(!res.headers().contains_key(h));
            }
            assert!(res.bytes().await.unwrap().is_empty());
        }
    }
}

#[tokio::test]
async fn ac_dlv_025_immutable_revalidation_across_header_lines() {
    let (_dir, _path, store) = temp_db();
    let server = launch(store).await;
    let manifest: Value =
        serde_json::from_str(include_str!("../../../ui/dist/manifest.json")).unwrap();
    let row = manifest["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| {
            row["path"].as_str().unwrap().starts_with("assets/")
                && row.get("br").is_some()
                && row.get("gzip").is_some()
                && row["cache"] != "revalidate"
        })
        .unwrap();
    let tag = format!("\"{}\"", row["br"]["sha256"].as_str().unwrap());
    let res = http_client()
        .get(format!("{}/{}", server.base, row["path"].as_str().unwrap()))
        .header("accept-encoding", "gzip")
        .header("accept-encoding", "br")
        .header("if-none-match", "\"stale\"")
        .header("if-none-match", format!("W/{tag}"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 304);
    assert_eq!(res.headers()["etag"], tag);
    assert_eq!(
        res.headers()["cache-control"],
        "public, max-age=31536000, immutable"
    );
    assert_eq!(res.headers()["vary"], "Accept-Encoding");
    security(&res);
    assert!(res.bytes().await.unwrap().is_empty());
}

#[tokio::test]
async fn ac_dlv_025_security_and_misses() {
    let (_dir, _path, store) = temp_db();
    let server = launch(store).await;
    let client = http_client();
    for path in [
        "/index.html",
        "/manifest.json",
        "/sw.js.br",
        "/sw.js.gz",
        "/unknown",
    ] {
        let res = fetch(&client, &format!("{}{path}", server.base)).await;
        assert_eq!(res.status(), 404);
        security(&res);
        for h in ["vary", "cache-control", "etag", "content-encoding"] {
            assert!(!res.headers().contains_key(h));
        }
        assert_eq!(res.text().await.unwrap(), "Not Found\n");
    }
}

#[tokio::test]
async fn ac_dlv_025_not_acceptable() {
    let (_dir, _path, store) = temp_db();
    let server = launch(store).await;
    let res = http_client()
        .get(format!("{}/", server.base))
        .header("Accept-Encoding", "*;q=0")
        .header("If-None-Match", "*")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 406);
    security(&res);
    assert_eq!(res.headers()["vary"], "Accept-Encoding");
    assert_eq!(res.headers()["cache-control"], "no-store");
    assert_eq!(res.headers()["content-type"], "text/plain; charset=utf-8");
    assert!(!res.headers().contains_key("etag"));
    assert_eq!(res.text().await.unwrap(), "Not Acceptable\n");
}

async fn scenario() {
    let (_dir, _path, store) = temp_db();
    let launched = launch(store).await;
    let base = launched.base.clone();
    let client = http_client();
    let stream_client = streaming_client();

    // Fixed revalidated routes.
    let root_res = fetch(&client, &format!("{base}/")).await;
    assert_eq!(root_res.status().as_u16(), 200);
    assert_eq!(
        root_res.headers()["content-type"],
        "text/html; charset=utf-8"
    );
    assert_eq!(root_res.headers()["cache-control"], "no-cache");
    let root_etag = root_res.headers()["etag"].to_str().unwrap().to_owned();
    let root_bytes = root_res.bytes().await.unwrap().to_vec();
    assert_eq!(
        root_etag,
        etag_of(&root_bytes),
        "strong etag = sha256(bytes)"
    );
    let html = String::from_utf8(root_bytes.clone()).unwrap();
    assert!(html.contains("<main"), "real shell markup: {html}");

    // Discover hashed assets from the served HTML.
    let find_asset = |ext: &str| -> String {
        let needle = "/assets/";
        html.match_indices(&needle)
            .filter_map(|(i, _)| {
                let rest = &html[i + needle.len()..];
                let end =
                    rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '-'))?;
                let name = &rest[..end];
                name.ends_with(ext).then(|| format!("/assets/{name}"))
            })
            .next()
            .unwrap_or_else(|| panic!("no {ext} asset linked in shell"))
    };
    let js_path = find_asset(".js");
    let css_path = find_asset(".css");

    // Manifest + sw (revalidated).
    let mut entries: Vec<ManifestEntry> = vec![ManifestEntry {
        path: "/".into(),
        bytes: root_bytes.clone(),
    }];
    for (path, ctype) in [
        ("/manifest.webmanifest", "application/manifest+json"),
        ("/sw.js", "text/javascript"),
    ] {
        let res = fetch(&client, &format!("{base}{path}")).await;
        assert_eq!(res.status().as_u16(), 200, "{path}");
        assert_eq!(res.headers()["content-type"], ctype, "{path}");
        assert_eq!(res.headers()["cache-control"], "no-cache", "{path}");
        let etag_hdr = res.headers()["etag"].to_str().unwrap().to_owned();
        let bytes = res.bytes().await.unwrap().to_vec();
        assert_eq!(etag_hdr, etag_of(&bytes), "{path}");
        entries.push(ManifestEntry {
            path: path.into(),
            bytes,
        });
    }

    // Include lazy chunks too, even when not linked directly from HTML.
    let manifest: Value =
        serde_json::from_str(include_str!("../../../ui/dist/manifest.json")).unwrap();
    let files = manifest["files"].as_array().unwrap();
    let icons: Value = serde_json::from_slice(
        &entries
            .iter()
            .find(|e| e.path == "/manifest.webmanifest")
            .unwrap()
            .bytes,
    )
    .unwrap();
    for icon in icons["icons"].as_array().unwrap() {
        let name = icon["src"].as_str().unwrap().trim_start_matches('/');
        assert!(
            files
                .iter()
                .any(|row| row["path"] == name && row["size"].as_u64().unwrap() > 0)
        );
    }
    for row in files {
        let name = row["path"].as_str().unwrap();
        if matches!(name, "index.html" | "manifest.webmanifest" | "sw.js") {
            continue;
        }
        let path = format!("/{name}");
        let want_type = match name.rsplit_once('.').unwrap().1 {
            "css" => "text/css; charset=utf-8",
            "png" => "image/png",
            "js" => "text/javascript",
            "svg" => "image/svg+xml",
            "ico" => "image/x-icon",
            "html" => "text/html; charset=utf-8",
            "webmanifest" => "application/manifest+json",
            _ => panic!("unknown MIME {name}"),
        };
        let immutable = row["cache"].as_str().map_or_else(
            || {
                name.starts_with("assets/")
                    || (name.starts_with("icons/") && name.contains(".v") && name.ends_with(".png"))
            },
            |cache| cache == "immutable",
        );
        let res = fetch(&client, &format!("{base}{path}")).await;
        assert_eq!(res.status().as_u16(), 200, "{path}");
        assert_eq!(res.headers()["content-type"], want_type, "{path}");
        assert_eq!(
            res.headers()["cache-control"],
            if immutable {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            },
            "{path}"
        );
        let bytes = res.bytes().await.unwrap().to_vec();
        assert!(!bytes.is_empty(), "{path} empty");
        if path.starts_with("/assets/") && immutable {
            let stem = path.rsplit('/').next().unwrap().rsplit_once('.').unwrap().0;
            if let Some((_, hash)) = stem.rsplit_once(['-', '.']) {
                assert!(
                    hash.len() >= 8 && hash.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
                    "hashed chunk {path}"
                );
            } else {
                assert_eq!(
                    stem,
                    sha256_hex(&bytes),
                    "filename digest == sha256(bytes) for {path}"
                );
                assert_eq!(stem.len(), 64);
            }
        }
        entries.push(ManifestEntry {
            path: path.to_owned(),
            bytes,
        });
    }

    for entry in &entries {
        let res = fetch(&client, &format!("{base}{}", entry.path)).await;
        security(&res);
        assert_eq!(res.headers()["vary"], "Accept-Encoding");
        assert!(!res.headers().contains_key("content-encoding"));
        assert_eq!(res.headers()["etag"], etag_of(&entry.bytes));
    }

    // The served HTML must reference exactly the hashed files we fetched.
    assert!(html.contains(&js_path), "html links js {js_path}");
    assert!(html.contains(&css_path), "html links css {css_path}");

    // ETag / 304 on revalidated files (root, manifest, sw).
    for entry in entries
        .iter()
        .filter(|e| !e.path.starts_with("/assets/") && !e.path.starts_with("/icons/"))
    {
        let etag = etag_of(&entry.bytes);
        let res = client
            .get(format!("{base}{}", entry.path))
            .header("if-none-match", &etag)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 304, "{} revalidation", entry.path);
        assert_eq!(res.headers()["etag"].to_str().unwrap(), etag);
        assert_eq!(res.headers()["cache-control"], "no-cache");
        let body = res.bytes().await.unwrap();
        assert!(body.is_empty(), "{} 304 body must be empty", entry.path);
        // Stale etag serves full body again.
        let res = client
            .get(format!("{base}{}", entry.path))
            .header("if-none-match", "\"stale000\"")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 200, "{} stale etag", entry.path);
    }
    // §6.9 requires weak comparison, but still requires the exact opaque tag.
    {
        let weak = format!("W/{}", etag_of(&root_bytes));
        let res = client
            .get(format!("{base}/"))
            .header("if-none-match", weak)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 304);
        assert_eq!(res.headers()["etag"], root_etag);
        assert!(res.bytes().await.unwrap().is_empty());
        let stale = client
            .get(format!("{base}/"))
            .header("if-none-match", "W/\"stale\"")
            .send()
            .await
            .unwrap();
        assert_eq!(stale.status(), 200);
        assert_eq!(stale.bytes().await.unwrap(), root_bytes);
    }

    // dist/manifest.json embedded: served bytes match its hashes/sizes,
    // and budgets hold. Read it through the embedded dir listing route?
    // manifest.json is build metadata, not a public route: assert 404,
    // then verify budgets from the on-disk committed dist via the
    // workspace-relative path computed from CARGO_MANIFEST_DIR.
    let res = fetch(&client, &format!("{base}/manifest.json")).await;
    assert_eq!(res.status().as_u16(), 404);
    verify_dist_manifest(&entries);

    // Unknown routes / asset misses: no SPA fallback.
    for path in [
        "/tasks/1",
        "/nope",
        "/assets/0000deadbeef.js",
        "/icons/128.v1.png",
        "/sw2.js",
    ] {
        let res = fetch(&client, &format!("{base}{path}")).await;
        assert_eq!(res.status().as_u16(), 404, "{path}");
        let ctype = res.headers()["content-type"]
            .to_str()
            .unwrap_or("")
            .to_owned();
        assert!(
            !ctype.contains("text/html"),
            "{path} must not serve shell, got {ctype}"
        );
    }
    // Non-GET methods on assets pin the boundary behaviour (404).
    for method in [
        reqwest::Method::POST,
        reqwest::Method::PUT,
        reqwest::Method::DELETE,
    ] {
        let res = client
            .request(method.clone(), format!("{base}/"))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 404, "{method} /");
    }
    let head = client.head(format!("{base}/")).send().await.unwrap();
    assert_eq!(head.status().as_u16(), 404, "HEAD rejected by boundary");

    // Assets are public (no bearer) but Host protection still applies:
    // a foreign Host is rejected by the boundary guard even for /.
    {
        let res = client
            .get(format!("{base}/"))
            .header("host", "evil.example:9999")
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status().as_u16(),
            403,
            "foreign host rejected for assets"
        );
    }

    // no-store on EVERY /api response: health, success, error envelopes.
    {
        let res = fetch(&client, &format!("{base}/api/v1/health")).await;
        assert_eq!(res.status().as_u16(), 200);
        assert_no_store(&res, "health");
    }
    {
        let res = fetch_auth(&client, &format!("{base}/api/v1/projects")).await;
        assert_eq!(res.status().as_u16(), 200);
        assert_no_store(&res, "list projects");
    }
    {
        // 401 (no token on protected api)
        let res = fetch(&client, &format!("{base}/api/v1/projects")).await;
        assert_eq!(res.status().as_u16(), 401);
        assert_no_store(&res, "401 envelope");
        let body: Value = res.json().await.unwrap();
        assert_eq!(body["error"]["code"], "UNAUTHORIZED");
    }
    {
        // 404 envelope under /api
        let res = fetch_auth(&client, &format!("{base}/api/v1/projects/nope")).await;
        assert_eq!(res.status().as_u16(), 404);
        assert_no_store(&res, "404 envelope");
    }
    {
        // 400 envelope (bad slug)
        let res = fetch_auth(&client, &format!("{base}/api/v1/projects/Bad")).await;
        assert_eq!(res.status().as_u16(), 400);
        assert_no_store(&res, "400 envelope");
    }
    {
        // Unknown /api path -> JSON 404 envelope + no-store.
        let res = fetch_auth(&client, &format!("{base}/api/v1/bogus")).await;
        assert_eq!(res.status().as_u16(), 404);
        assert_no_store(&res, "unknown api");
        assert!(
            res.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("application/json")
        );
    }

    // SSE + no-store, and markdown export keeps its own no-store.
    let (s, b) = post_json(
        &client,
        &format!("{base}/api/v1/projects"),
        json!({"slug":"demo","name":"Demo"}),
    )
    .await;
    assert_eq!(s, 200, "{b}");
    {
        let res = timeout(
            Duration::from_secs(5),
            stream_client
                .get(format!("{base}/api/v1/events?project=demo"))
                .bearer_auth(TOKEN)
                .send(),
        )
        .await
        .expect("sse timeout")
        .unwrap();
        assert_eq!(res.status().as_u16(), 200);
        assert!(
            res.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("text/event-stream")
        );
        assert_no_store(&res, "sse");
        drop(res);
    }
    {
        let res = fetch_auth(
            &client,
            &format!("{base}/api/v1/projects/demo/export/markdown"),
        )
        .await;
        assert_eq!(res.status().as_u16(), 200);
        assert_no_store(&res, "markdown export");
        assert!(
            res.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("text/markdown")
        );
    }

    // --no-ui: every manifest route 404s, /api keeps working.
    let (_d2, _p2, store2) = temp_db();
    let (launched2, _pp) = launch_with(store2, SseConfig::default(), UiMode::Disabled).await;
    let base2 = launched2.base.clone();
    for path in entries.iter().map(|e| &e.path) {
        let res = fetch(&client, &format!("{base2}{path}")).await;
        assert_eq!(res.status().as_u16(), 404, "no-ui {path}");
    }
    {
        let res = fetch(&client, &format!("{base2}/api/v1/health")).await;
        assert_eq!(res.status().as_u16(), 200, "no-ui health still works");
        assert_no_store(&res, "no-ui health");
    }
}

fn verify_dist_manifest(entries: &[ManifestEntry]) {
    // Committed dist on disk (workspace layout relative to this crate).
    let dist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ui/dist");
    let manifest_text = std::fs::read_to_string(dist.join("manifest.json"))
        .expect("ui/dist/manifest.json must exist (committed build output)");
    let manifest: Value = serde_json::from_str(&manifest_text).unwrap();
    let files = manifest["files"].as_array().expect("manifest files array");
    assert!(!files.is_empty());

    // Every served entry matches a manifest row by exact hash+size.
    for entry in entries {
        let served_name = entry.path.trim_start_matches('/');
        let disk_name = if entry.path == "/" {
            "index.html"
        } else {
            served_name
        };
        let row = files
            .iter()
            .find(|f| f["path"] == disk_name)
            .unwrap_or_else(|| panic!("served {} not in dist manifest ({disk_name})", entry.path));
        assert_eq!(
            row["sha256"].as_str().unwrap(),
            sha256_hex(&entry.bytes),
            "{disk_name}"
        );
        assert_eq!(
            row["size"].as_u64().unwrap(),
            entry.bytes.len() as u64,
            "{disk_name}"
        );
        // Disk bytes are the embedded bytes.
        let disk_bytes = std::fs::read(dist.join(disk_name)).unwrap();
        assert_eq!(disk_bytes, entry.bytes, "{disk_name} disk==served");
    }
    // Exact allowlist: manifest lists only the public routes' files.
    let mut listed: Vec<&str> = files.iter().map(|f| f["path"].as_str().unwrap()).collect();
    listed.sort();
    let mut served_names: Vec<String> = entries
        .iter()
        .map(|e| {
            if e.path == "/" {
                "index.html".to_owned()
            } else {
                e.path.trim_start_matches('/').to_owned()
            }
        })
        .collect();
    served_names.sort();
    assert_eq!(
        listed,
        served_names.iter().map(String::as_str).collect::<Vec<_>>(),
        "allowlist exact"
    );

    // Budgets: real gzip numbers computed by ui/build.mjs (node zlib),
    // asserted here against the spec ceilings, plus raw-size recompute.
    let budgets = &manifest["budgets"];
    let shell = budgets["shell_gzip_bytes"]
        .as_u64()
        .expect("shell gzip budget");
    let inline = budgets["inline_critical_css_gzip_bytes"]
        .as_u64()
        .expect("inline gzip budget");
    let precache = budgets["precache_gzip_bytes"]
        .as_u64()
        .expect("precache gzip budget");
    assert!(
        shell > 0 && shell <= 60 * 1024,
        "shell gzip {shell} <= 60KiB"
    );
    assert!(
        inline <= 5 * 1024,
        "inline critical css gzip {inline} <= 5KiB"
    );
    assert!(
        precache > 0 && precache <= 180 * 1024,
        "precache gzip {precache} <= 180KiB"
    );
    assert!(precache >= shell);
    // Raw precache recompute (04 §5, 08 §6 item 6): the sum of the
    // unique decoded precache bodies — every manifest file row,
    // icons and manifest and sw.js included — must fit the raw
    // 180 KiB ceiling. The shell's own ceiling is the gzip assert
    // above; there is no separate raw-shell ceiling in the spec.
    let raw_precache: u64 = files.iter().map(|f| f["size"].as_u64().unwrap()).sum();
    assert!(
        raw_precache > 0 && raw_precache <= 180 * 1024,
        "raw precache {raw_precache}"
    );
    // No sourcemaps or absolute host paths in dist text files.
    for f in files {
        let path = f["path"].as_str().unwrap();
        assert!(!path.ends_with(".map"), "no source maps: {path}");
        let bytes = std::fs::read(dist.join(path)).unwrap();
        if path.ends_with(".png") {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        assert!(
            !text.contains("/home/"),
            "{path} contains absolute host path"
        );
    }
}

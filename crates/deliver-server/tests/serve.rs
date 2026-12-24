//! Test-only served-build launcher smoke (TASK-019 for P6; P7 reruns
//! against `deliver serve`).
#[allow(dead_code)]
#[path = "support/serve.rs"]
mod support;

use serde_json::json;
use std::time::Duration;
use support::*;
use tokio::time::timeout;

#[tokio::test(flavor = "current_thread")]
async fn served_build_smoke() {
    timeout(Duration::from_secs(30), smoke()).await.unwrap();
}

async fn smoke() {
    let (_dir, _path, store) = temp_db();
    let launched = launch(store).await;
    let client = http_client();

    let root = client
        .get(format!("{}/", launched.base))
        .send()
        .await
        .unwrap();
    assert_eq!(root.status().as_u16(), 200);
    assert_eq!(root.headers()["content-type"], "text/html; charset=utf-8");
    let html = root.text().await.unwrap();
    assert!(
        html.contains(r#"<div id="app">"#),
        "real shell markup: {html}"
    );

    let health = client
        .get(format!("{}/api/v1/health", launched.base))
        .send()
        .await
        .unwrap();
    assert_eq!(health.status().as_u16(), 200);

    let (status, body) = post_json(
        &client,
        &format!("{}/api/v1/projects", launched.base),
        json!({"slug":"demo","name":"Demo"}),
    )
    .await;
    assert_eq!(status, 200, "{body}");

    let list = client
        .get(format!("{}/api/v1/projects", launched.base))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(list.status().as_u16(), 200);
    let list_body: serde_json::Value = list.json().await.unwrap();
    assert_eq!(list_body["data"]["projects"][0]["slug"], "demo");
}

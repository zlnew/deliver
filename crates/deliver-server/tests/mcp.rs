use sha2::{Digest, Sha256};
use std::process::Command;

const BASE: &str = "8cd1ff1be0a4c2aebcebd95bc282196709f6d99a";

#[test]
fn eval_plan_pins_product_fingerprint() {
    let doc = plan();
    let section = doc
        .split_once("\n## Product fingerprint\n")
        .unwrap()
        .1
        .split("\n## ")
        .next()
        .unwrap();
    assert!(section.contains(&format!("Base commit: `{BASE}`")));
    assert!(section.contains("state of the product at pre-registration"));
    assert!(section.contains("Later product changes require a new version note"));
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let git = || {
        let mut cmd = Command::new("git");
        cmd.current_dir(&root)
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1");
        cmd
    };
    let available = git()
        .args(["cat-file", "-e", &format!("{BASE}^{{commit}}")])
        .output()
        .unwrap()
        .status
        .success();
    if !available {
        eprintln!("fingerprint recompute skipped: base commit not present (shallow checkout)");
    }
    let mut commands = section.lines().filter(|line| line.starts_with("git "));
    for (label, expected, command) in [
        (
            "Server source",
            "a2058a03b5d4bf8317289197581950089dd07ece674311187df12e0bed38ae2e",
            format!("git ls-tree -r {BASE} -- crates/deliver-server/src | sha256sum"),
        ),
        (
            "Cargo.lock",
            "c447f7000de393aedfb5250a4ef9f094eda66f4452a19dba9e97d176b5634c3a",
            format!("git show {BASE}:Cargo.lock | sha256sum"),
        ),
    ] {
        let digest = section
            .lines()
            .find_map(|l| l.strip_prefix(&format!("{label} SHA-256: `")))
            .unwrap()
            .strip_suffix('`')
            .unwrap();
        assert_eq!(digest, expected);
        let line = commands.next().unwrap();
        assert_eq!(line, command);
        if available {
            // Execute only allowlisted git arguments, never shell-evaluate Markdown.
            // Hash the exact stdout bytes in-process, including the trailing LF.
            let args = line
                .strip_prefix("git ")
                .unwrap()
                .strip_suffix(" | sha256sum")
                .unwrap();
            let output = git().args(args.split_ascii_whitespace()).output().unwrap();
            assert!(output.status.success() && !output.stdout.is_empty());
            assert_eq!(hex::encode(Sha256::digest(output.stdout)), digest);
        }
    }
    assert!(commands.next().is_none());
}

const REVISION: &str = "2025-11-25";

fn plan() -> String {
    std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/eval-plan.md"
    ))
    .unwrap_or_default()
}

#[path = "fixtures/mcp/double.rs"]
mod double;

async fn bounded<T>(future: impl Future<Output = T>) -> T {
    tokio::time::timeout(std::time::Duration::from_secs(5), future)
        .await
        .expect("call timeout")
}

#[path = "fixtures/mcp/client.rs"]
mod client;

#[tokio::test]
async fn ac_dlv_016_protocol_fixture() {
    assert!(plan().contains(&format!("MCP revision: `{REVISION}`")));
    tokio::time::timeout(std::time::Duration::from_secs(45), client::exercise())
        .await
        .expect("fixture watchdog");
}

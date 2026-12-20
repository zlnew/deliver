//! Direct stdio bypasses tracing filters and credential redaction.
use std::{fs, path::Path};

#[test]
fn server_has_no_direct_stdio() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut violations = Vec::new();
    scan(&src, &src, &mut violations);
    assert!(
        violations.is_empty(),
        "direct stdio in server source: {violations:?}"
    );
}

fn scan(root: &Path, dir: &Path, violations: &mut Vec<String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            scan(root, &path, violations);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            let source = fs::read_to_string(&path).unwrap();
            for (line, text) in source.lines().enumerate() {
                if text.trim_start().starts_with("//") {
                    continue;
                }
                for (offset, _) in text.match_indices('!') {
                    let name = text[..offset]
                        .trim_end()
                        .rsplit(|c: char| !c.is_alphanumeric() && c != '_')
                        .next();
                    if matches!(
                        name,
                        Some("println" | "eprintln" | "print" | "eprint" | "dbg")
                    ) {
                        violations.push(format!(
                            "{}:{}",
                            path.strip_prefix(root).unwrap().display(),
                            line + 1
                        ));
                    }
                }
            }
        }
    }
}

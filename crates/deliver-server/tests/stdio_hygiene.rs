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
            Policy::inspect(root, &path, &source, violations);
        }
    }
}

// Lexical tripwire, not a proof against arbitrary ways to write a stream.
struct Policy;

impl Policy {
    fn inspect(root: &Path, path: &Path, source: &str, violations: &mut Vec<String>) {
        let source = code_only(source);
        let file = path.strip_prefix(root).unwrap();
        for (line, text) in source.lines().enumerate() {
            for token in forbidden(text) {
                if !ALLOWED
                    .iter()
                    .any(|&(name, word, _, _)| file == Path::new(name) && word == token)
                {
                    violations.push(format!("{}:{}:{token}", file.display(), line + 1));
                }
            }
        }
        if source.contains('!') {
            let mut previous = "";
            for (line, text) in source.lines().enumerate() {
                if text.trim_start().starts_with("//") {
                    continue;
                }
                // The bang may be on a later line than the macro name.
                let joined;
                let current = text;
                let text = if text.trim_start().starts_with('!') {
                    joined = format!("{previous}{text}");
                    &joined
                } else {
                    text
                };
                if !current.trim().is_empty() {
                    previous = current
                        .trim_end()
                        .rsplit(|c: char| !c.is_alphanumeric() && c != '_')
                        .next()
                        .unwrap();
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

// (relative file, exact token, expected occurrences, reason). Counts also
// catch a second writer added to the one permitted boundary module.
const ALLOWED: &[(&str, &str, usize, &str)] = &[
    ("wire.rs", "stderr", 1, "filtered request event writer"),
    (
        "wire.rs",
        "tracing_subscriber",
        5,
        "install_stderr registry, layer and target filter",
    ),
];

fn forbidden(code: &str) -> impl Iterator<Item = &str> {
    code.split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|word| {
            matches!(
                *word,
                "stdin"
                    | "stdout"
                    | "stderr"
                    | "tracing_subscriber"
                    | "with_default"
                    | "set_default"
                    | "set_global_default"
            )
        })
}

#[test]
fn allowlist_matches_the_boundary() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for &(file, token, expected, reason) in ALLOWED {
        let code = code_only(&fs::read_to_string(src.join(file)).unwrap());
        assert_eq!(
            forbidden(&code).filter(|word| *word == token).count(),
            expected,
            "{file}:{token}: {reason}"
        );
    }
}

// Return the length of a comment or literal starting here. Byte strings
// and byte chars use the same delimiters as their unprefixed counterparts.
fn skip(s: &[u8]) -> Option<usize> {
    if s.starts_with(b"//") {
        return Some(s.iter().position(|b| *b == b'\n').unwrap_or(s.len()));
    }
    if s.starts_with(b"/*") {
        let (mut depth, mut pos) = (1, 2);
        while depth > 0 && pos < s.len() {
            match &s[pos..] {
                [b'/', b'*', ..] => {
                    depth += 1;
                    pos += 2;
                }
                [b'*', b'/', ..] => {
                    depth -= 1;
                    pos += 2;
                }
                _ => pos += 1,
            }
        }
        return Some(pos);
    }
    if matches!(s, [b'b' | b'c', b'"' | b'\'' | b'r', ..]) {
        return skip(&s[1..]).map(|size| size + 1);
    }
    if s[0] == b'r' {
        let hashes = s[1..].iter().take_while(|b| **b == b'#').count();
        if s.get(1 + hashes) == Some(&b'"') {
            let end = &s[1..1 + hashes];
            let start = 2 + hashes;
            let close = s[start..]
                .windows(1 + hashes)
                .position(|w| w[0] == b'"' && &w[1..] == end);
            return Some(close.map_or(s.len(), |i| start + i + 1 + hashes));
        }
    }
    let quote = s[0];
    if quote == b'\'' {
        // A lifetime/label ('a, 'static) isn't a character literal.
        let width = 1 + s[2.min(s.len())..]
            .iter()
            .take_while(|b| (**b & 0xc0) == 0x80)
            .count();
        if s.get(1) != Some(&b'\\') && s.get(1 + width) != Some(&quote) {
            return None;
        }
    } else if quote != b'"' {
        return None;
    }
    let mut pos = 1;
    while pos < s.len() {
        if s[pos] == quote {
            return Some(pos + 1);
        }
        pos += if s[pos] == b'\\' { 2 } else { 1 };
    }
    Some(s.len())
}

fn code_only(source: &str) -> String {
    let input = source.as_bytes();
    let mut code = input.to_vec();
    let mut i = 0;
    while i < input.len() {
        if let Some(len) = skip(&input[i..]) {
            for byte in &mut code[i..i + len] {
                if *byte != b'\n' {
                    *byte = b' ';
                }
            }
            i += len;
        } else {
            i += 1;
        }
    }
    String::from_utf8(code).unwrap()
}

fn findings(source: &str) -> Vec<String> {
    let mut found = Vec::new();
    Policy::inspect(
        Path::new("src"),
        Path::new("src/sample.rs"),
        source,
        &mut found,
    );
    found
}

#[test]
fn catches_direct_sinks_and_subscribers() {
    for snippet in [
        r#"println!("x")"#,
        r#"println ! ("x")"#,
        "println!{}",
        "dbg /* comment */ ! (x)",
        "eprint\n!(x)",
        "eprintln!(x)",
        "print!(x)",
        r#"std::io::stderr().write_all(b"x")"#,
        r#"writeln!(std::io::stdout(), "x")"#,
        "use std::io::stdin as input;",
        "tracing_subscriber::fmt().init()",
        "tracing::subscriber::with_default(..)",
        "set_default(x)",
        "set_global_default(x)",
        "#[cfg(test)] fn test() { dbg!(secret); }",
    ] {
        assert_eq!(findings(snippet).len(), 1, "missed {snippet}");
    }
}

#[test]
fn ignores_comments_literals_and_partial_identifiers() {
    let clean = r###"
        /* println!("x") /* stderr */ stdout */
        // println!("x")
        let x = 1; // println!("x")
        /// uses stdout
        const S: &str = "println!";
        r#"eprintln!"#
        br##"dbg!("stderr")"##
        b"stderr"
        "escaped \" stdout"
        let chars = ['"', '\'', b'"', 'λ'];
        fn print_header<'a>(x: &'a str) { pretty_print(x); }
        let my_stderr_helper = stdout_like;
    "###;
    assert!(findings(clean).is_empty());
    assert_eq!(
        findings("/* a\n /* b */ c */\nstdout()")[0],
        "sample.rs:3:stdout"
    );
}

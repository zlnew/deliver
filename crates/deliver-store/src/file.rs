//! File labels only: never open a URI or use it in a response header.
use crate::{StoreError as Error, submit::stored_copy};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

fn decode(input: &str) -> Option<String> {
    let mut bytes = input.bytes();
    let mut out = Vec::new();
    while let Some(b) = bytes.next() {
        out.push(if b == b'%' {
            let hi = char::from(bytes.next()?).to_digit(16)?;
            let lo = char::from(bytes.next()?).to_digit(16)?;
            (16 * hi + lo) as u8
        } else {
            b
        });
    }
    String::from_utf8(out).ok()
}

fn name(uri: &str) -> String {
    const FALLBACK: &str = "Unnamed file";
    let mut path = uri.split(['?', '#']).next().unwrap_or_default();
    let scheme = path.split_once(':').filter(|(s, _)| {
        s.len() > 1
            && s.as_bytes()[0].is_ascii_alphabetic()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
    });
    if let Some((prefix, rest)) = scheme {
        if prefix.eq_ignore_ascii_case("data") {
            return FALLBACK.into();
        }
        path = match rest.strip_prefix("//") {
            Some(authority) => authority.find('/').map_or("", |i| &authority[i..]),
            None => rest,
        };
    }
    let path = path.trim_end_matches(['/', '\\']);
    let last = if let Some((_, tail)) = path.rsplit_once(['/', '\\']) {
        tail
    } else if scheme.is_some() {
        path.rsplit(':').next().unwrap_or_default()
    } else {
        path
    };
    let decoded = decode(last).unwrap_or_else(|| last.to_owned());
    let safe=decoded.replace(|c:char| c.is_control() || matches!(c,'/'|'\\'|'\u{061c}'|'\u{200e}'|'\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200b}'|'\u{2060}'|'\u{feff}'),"�");
    match safe.trim() {
        "" | "." | ".." => FALLBACK.into(),
        s => s.to_owned(),
    }
}

// The API uses the extension before shortening and never returns the name.
#[cfg(test)]
fn display_name(uri: &str) -> String {
    let name = name(uri);
    let n = name.chars().count();
    if n <= 120 {
        return name;
    }
    name.chars()
        .take(80)
        .chain(['…'])
        .chain(name.chars().skip(n - 39))
        .collect()
}

fn media_type(uri: &str, copy: bool) -> &'static str {
    let name = name(uri);
    let ext = name.rsplit_once('.').map_or("", |(_, e)| e);
    match ext.to_ascii_lowercase().as_str() {
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "ts" | "tsx" => "text/typescript",
        "js" | "mjs" | "cjs" | "jsx" => "text/javascript",
        "rs" => "text/rust",
        "py" => "text/x-python",
        "sql" => "text/x-sql",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "zip" => "application/zip",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        _ if copy => "text/plain",
        _ => "application/octet-stream",
    }
}

pub(crate) fn metadata(
    db: &Connection,
    project: &str,
    id: &str,
    key: &str,
    uri: &str,
) -> Result<Value, Error> {
    let (submitted, summary): (String, Option<String>) = db.query_row(
        "SELECT created_at,json_extract(payload,'$.summary') FROM events
         WHERE project_id=? AND entity_key=? AND type = 'task.artifact_submitted'
         ORDER BY id DESC LIMIT 1",
        params![project, key],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let copy = stored_copy(db, id)?;
    let lines = copy
        .as_ref()
        .map(|b| b.iter().filter(|&&c| c == b'\n').count() + usize::from(!b.ends_with(b"\n")));
    Ok(
        json!({"submitted_at":submitted,"summary":summary,"has_copy":copy.is_some(),
        "size_bytes":copy.as_ref().map(Vec::len),"lines":lines,"media_type":media_type(uri,copy.is_some())}),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn a3_display_names() {
        for (uri, expected) in [
            (
                "billing://artifacts/invoice-export.txt",
                "invoice-export.txt",
            ),
            ("https://host/a/report.pdf?token=abc#p2", "report.pdf"),
            ("https://user:pass@host", "Unnamed file"),
            ("https://host/out/", "out"),
            ("urn:build:alpha", "alpha"),
            ("out/my%20file.md", "my file.md"),
            ("out/100%.txt", "100%.txt"),
            ("out/a%2Fb.txt", "a�b.txt"),
            ("out/%252e.txt", "%2e.txt"),
            ("out/evil%E2%80%AEtxt.exe", "evil�txt.exe"),
            ("C:\\out\\x.csv", "x.csv"),
            ("out/%2E%2E", "Unnamed file"),
            ("data:text/plain,hello", "Unnamed file"),
        ] {
            assert_eq!(super::display_name(uri), expected);
        }
        let long = "é".repeat(123);
        assert_eq!(
            super::display_name(&long),
            format!("{}…{}", "é".repeat(80), "é".repeat(39))
        );
    }
}

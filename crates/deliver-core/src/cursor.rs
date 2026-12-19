//! AC-DLV-018: opaque, query-bound, exclusive pagination positions.

use crate::{canonical::parse_strict, types::ProjectId};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::Value;
use thiserror::Error;

/// Normalized query context, supplied independently of the token.
#[derive(Debug, Clone, Copy)]
pub struct Binding<'a> {
    pub project: Option<&'a str>,
    pub path: &'a str,
    pub filters: &'a Value,
}

#[derive(Debug, Error)]
#[error("invalid or mismatched cursor")]
pub struct CursorError;

/// Immutable validated position. Cache the wire form so encoding is infallible.
#[derive(Debug, Clone, PartialEq)]
pub struct Cursor {
    project: Option<String>,
    path: String,
    filters: Value,
    last_id: String,
    token: String,
}

impl Cursor {
    /// Validate the binding and canonical uppercase ULID before issuance.
    pub fn new(binding: Binding<'_>, last_id: &str) -> Result<Self, CursorError> {
        let Binding {
            project,
            path,
            filters,
        } = binding;
        if let Some(slug) = project
            && (slug.len() > 63
                || !slug.starts_with(|c: char| c.is_ascii_lowercase())
                || !slug
                    .bytes()
                    .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-')))
        {
            return Err(CursorError);
        }
        // All domain IDs use the same ULID parser, independent of collection.
        if path.is_empty() || !filters.is_object() || last_id.parse::<ProjectId>().is_err() {
            return Err(CursorError);
        }
        let bytes = serde_json_canonicalizer::to_vec(&(1, project, path, filters, last_id))
            .map_err(|_| CursorError)?;
        Ok(Self {
            project: project.map(str::to_owned),
            path: path.into(),
            filters: filters.clone(),
            last_id: last_id.into(),
            token: URL_SAFE_NO_PAD.encode(bytes),
        })
    }

    pub fn binding(&self) -> Binding<'_> {
        Binding {
            project: self.project.as_deref(),
            path: &self.path,
            filters: &self.filters,
        }
    }

    /// Seek strictly after this ID in ascending order.
    pub fn last_id(&self) -> &str {
        &self.last_id
    }
}

/// Unpadded base64url of the canonical five-element tuple.
pub fn encode(cursor: &Cursor) -> String {
    cursor.token.clone()
}

/// Only the seek ID comes from the caller's token. Reconstructing all other
/// fields from trusted context enforces version, types, binding and exact JCS.
pub fn decode(token: &str, expected: Binding<'_>) -> Result<Cursor, CursorError> {
    let bytes = URL_SAFE_NO_PAD.decode(token).map_err(|_| CursorError)?;
    let value = parse_strict(&bytes).map_err(|_| CursorError)?;
    let [_, _, _, _, Value::String(id)] = value.as_array().ok_or(CursorError)?.as_slice() else {
        return Err(CursorError);
    };
    let cursor = Cursor::new(expected, id)?;
    if cursor.token != token {
        return Err(CursorError);
    }
    Ok(cursor)
}

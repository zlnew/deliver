//! Strict wire JSON and shared RFC 8785 digest primitives.

use serde::de::{DeserializeOwned, IgnoredAny};
use serde_json::{Deserializer, Map, Number, Value};
use sha2::{Digest, Sha256};
use std::{fmt, str::FromStr};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CanonicalError {
    #[error("invalid JSON")]
    Invalid,
    #[error("duplicate object key")]
    Duplicate,
    #[error("invalid JSON or canonical serialization")]
    Json(#[from] serde_json::Error),
    #[error("expected 64 lowercase hexadecimal digits")]
    Hash,
}

/// Parse one UTF-8 document, rejecting duplicate decoded keys before map
/// insertion. As with serde_json, limit nesting at the untrusted boundary.
pub fn parse_strict(bytes: &[u8]) -> Result<Value, CanonicalError> {
    let mut input = Input(std::str::from_utf8(bytes).map_err(|_| CanonicalError::Invalid)?);
    let value = input.value(128)?;
    if !input.trim().is_empty() {
        return Err(CanonicalError::Invalid);
    }
    Ok(value)
}

struct Input<'a>(&'a str);

impl<'a> Input<'a> {
    fn trim(&mut self) -> &'a str {
        self.0 = self.0.trim_start_matches([' ', '\t', '\n', '\r']);
        self.0
    }

    fn take(&mut self, ch: char) -> bool {
        if let Some(rest) = self.trim().strip_prefix(ch) {
            self.0 = rest;
            return true;
        }
        false
    }

    // Delegate scalar grammar, string escapes and surrogate checks to serde_json.
    fn scalar<T: DeserializeOwned>(&mut self) -> Result<T, CanonicalError> {
        let mut stream = Deserializer::from_str(self.trim()).into_iter::<T>();
        let value = stream.next().ok_or(CanonicalError::Invalid)??;
        let used = stream.byte_offset();
        self.0 = &self.0[used..];
        Ok(value)
    }

    fn value(&mut self, depth: usize) -> Result<Value, CanonicalError> {
        if depth == 0 {
            return Err(CanonicalError::Invalid);
        }
        if self.take('{') {
            let mut map = Map::new();
            if !self.take('}') {
                loop {
                    let key = self.scalar::<String>()?;
                    if !self.take(':') {
                        return Err(CanonicalError::Invalid);
                    }
                    if map.insert(key, self.value(depth - 1)?).is_some() {
                        return Err(CanonicalError::Duplicate);
                    }
                    if self.take('}') {
                        break;
                    }
                    if !self.take(',') {
                        return Err(CanonicalError::Invalid);
                    }
                }
            }
            return Ok(Value::Object(map));
        }
        if self.take('[') {
            let mut array = Vec::new();
            if !self.take(']') {
                loop {
                    array.push(self.value(depth - 1)?);
                    if self.take(']') {
                        break;
                    }
                    if !self.take(',') {
                        return Err(CanonicalError::Invalid);
                    }
                }
            }
            return Ok(Value::Array(array));
        }
        if matches!(self.trim().as_bytes().first(), Some(b'-' | b'0'..=b'9')) {
            // Validate grammar without serde_json's default lossy decimal
            // conversion. Preserve integral types; round decimals once via std.
            let start = self.0;
            self.scalar::<IgnoredAny>()?;
            let token = &start[..start.len() - self.0.len()];
            let number = token
                .parse::<u64>()
                .map(Number::from)
                .ok()
                .or_else(|| token.parse::<i64>().map(Number::from).ok())
                .or_else(|| Number::from_f64(token.parse().ok()?))
                .ok_or(CanonicalError::Invalid)?;
            return Ok(Value::Number(number));
        }
        self.scalar()
    }
}

/// Encode JCS UTF-8. Even integer values are serialized as binary64; use
/// strings for identifiers that must retain precision beyond 2^53.
pub fn canonicalize(value: &Value) -> Result<Vec<u8>, CanonicalError> {
    Ok(serde_json_canonicalizer::to_vec(value)?)
}

/// A validated lowercase SHA-256 digest.
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(try_from = "String")]
pub struct Sha256Hex(String);

impl Sha256Hex {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}
impl fmt::Display for Sha256Hex {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl FromStr for Sha256Hex {
    type Err = CanonicalError;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        s.to_owned().try_into()
    }
}
impl TryFrom<String> for Sha256Hex {
    type Error = CanonicalError;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        if s.len() != 64 || !s.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f')) {
            return Err(CanonicalError::Hash);
        }
        Ok(Self(s))
    }
}

/// Hash exactly the supplied bytes, with no delimiters.
pub fn sha256_hex(bytes: &[u8]) -> Sha256Hex {
    Sha256Hex(hex::encode(Sha256::digest(bytes)))
}

/// Shared content/lineage and ledger hash. Callers sort lineage arrays first;
/// JCS orders object keys only (AC-DLV-005, AC-DLV-014).
pub fn canonical_digest(value: &Value) -> Result<Sha256Hex, CanonicalError> {
    Ok(sha256_hex(&canonicalize(value)?))
}

/// AC-DLV-019: hash normalized inputs and effective audit labels in wire order.
pub fn request_digest(
    path_params: &Value,
    normalized_body: &Value,
    actor: &str,
    source: &str,
) -> Result<Sha256Hex, CanonicalError> {
    Ok(sha256_hex(&serde_json_canonicalizer::to_vec(&(
        path_params,
        normalized_body,
        actor,
        source,
    ))?))
}

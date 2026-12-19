//! Grant digest and chain verifier (REQ-DLV-014 / AC-DLV-014, TASK-007).
//!
//! Pure: no I/O, clock or randomness, and no panics on any input.
//!
//! `grant_hash` is the lowercase SHA-256 of the UTF-8 RFC 8785 encoding of
//! a JSON object holding every `delivery_grants` column except `grant_hash`
//! itself (05-data-schema §4), including nulls: `id`, `project_id`,
//! `grant_key`, `task_id`, `spec_rev_id`, `artifact_uri`, `artifact_hash`,
//! `attestation_ids`, `mode`, `override_reasons_json` (the decoded array,
//! or null), `approved_by`, `prev_hash` and `issued_at`. No delimiters.
//! `attestation_ids` enters the object decoded, sorted and deduplicated.
//!
//! Verification walks grant keys in numeric order (GRT-999 -> GRT-1000,
//! never lexical) from GENESIS through a requested key or the counter tip,
//! requiring contiguous keys, each previous link, each recomputed digest
//! and each proof binding, and reports the first broken key with a typed
//! reason. This detects inconsistency in a stored chain; like the schema
//! (§6 item 8) it does not prove anything against wholesale replacement of
//! the input set itself.
use crate::{
    canonical::{CanonicalError, Sha256Hex, canonical_digest},
    types::{
        AttestationId, GrantId, GrantMode, GrtKey, ProjectId, SpecRevisionId, TaskId, Timestamp,
    },
};
use serde_json::{Map, Value};
use std::collections::BTreeSet;
use thiserror::Error;

/// First grant's `prev_hash` sentinel (schema §4).
pub const GENESIS: &str = "GENESIS";

/// One immutable delivery grant row (schema §4, `delivery_grants`).
///
/// `override_reasons` is the decoded `override_reasons_json` array (or
/// `None` for null). `attestation_ids` may be supplied unsorted or with
/// duplicates; the hashed object always carries the sorted unique set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub id: GrantId,
    pub project_id: ProjectId,
    pub grant_key: GrtKey,
    pub task_id: TaskId,
    pub spec_rev_id: SpecRevisionId,
    pub artifact_uri: String,
    pub artifact_hash: Sha256Hex,
    pub attestation_ids: Vec<AttestationId>,
    pub mode: GrantMode,
    pub override_reasons: Option<Value>,
    pub approved_by: Option<String>,
    pub prev_hash: String,
    pub grant_hash: Sha256Hex,
    pub issued_at: Timestamp,
}

/// Proof-binding facts for one attestation, as later supplied by the store
/// (attestation row joined to its task's spec pin): the attestation must be
/// bound to the grant's task, spec revision and artifact hash.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttestationBinding {
    pub attestation_id: AttestationId,
    pub task_id: TaskId,
    pub spec_rev_id: SpecRevisionId,
    pub artifact_hash: Sha256Hex,
}

/// A chain verified through `tip`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedChain {
    pub verified_count: usize,
    pub tip: GrtKey,
}

/// The first broken grant key and why it broke.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokenGrant {
    pub grant_key: Option<GrtKey>,
    pub reason: BrokenReason,
}

/// Why a grant or chain link failed verification.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum BrokenReason {
    #[error("recomputed digest does not match stored grant_hash")]
    DigestMismatch,
    #[error("prev_hash does not equal the previous grant_hash")]
    BrokenPreviousLink,
    #[error("first grant does not link to GENESIS")]
    BadGenesis,
    #[error("missing grant link {expected}")]
    MissingLink { expected: GrtKey },
    #[error("duplicate grant key {key}")]
    DuplicateKey { key: GrtKey },
    #[error("grant {key} belongs to a different project than the chain")]
    ProjectMismatch { key: GrtKey },
    #[error("override reasons do not match the grant mode")]
    InvalidOverrideReasons,
    #[error("requested grant {key} is absent")]
    RequestedKeyAbsent { key: GrtKey },
    #[error("counter tip {tip:?} is absent from the chain")]
    MissingTip { tip: Option<GrtKey> },
    #[error("no binding supplied for proof {attestation_id}")]
    ProofBindingMissing { attestation_id: AttestationId },
    #[error("proof {attestation_id} is not bound to the grant task/spec/artifact")]
    ProofBindingMismatch { attestation_id: AttestationId },
}

/// A grant that cannot be hashed under the schema shape rules.
#[derive(Debug, Error)]
pub enum GrantError {
    #[error(transparent)]
    Canonical(#[from] CanonicalError),
    #[error(
        "override_reasons must be a nonempty array of objects exactly for HUMAN_OVERRIDE \
         (and null otherwise)"
    )]
    InvalidOverrideReasons,
}

/// Sorted unique proof ids, as hashed and as binding-checked.
fn sorted_unique(ids: &[AttestationId]) -> Vec<AttestationId> {
    ids.iter()
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// Schema §4 CHECK plus §6 item 8: override reasons are a nonempty array
/// exactly for `HUMAN_OVERRIDE`, null otherwise; every reason is an object.
fn valid_override_shape(mode: GrantMode, reasons: Option<&Value>) -> bool {
    match (mode, reasons) {
        (GrantMode::HumanOverride, Some(Value::Array(items))) => {
            !items.is_empty() && items.iter().all(Value::is_object)
        }
        (GrantMode::HumanOverride, _) => false,
        (_, None) => true,
        (_, Some(_)) => false,
    }
}

/// The hashed object: every `delivery_grants` column except `grant_hash`,
/// including nulls, with attestation ids decoded, sorted and unique.
pub fn grant_canonical_value(grant: &Grant) -> Value {
    let mut object = Map::new();
    let mut insert = |key: &str, value: Value| {
        object.insert(key.to_string(), value);
    };
    insert("id", Value::String(grant.id.to_string()));
    insert("project_id", Value::String(grant.project_id.to_string()));
    insert("grant_key", Value::String(grant.grant_key.to_string()));
    insert("task_id", Value::String(grant.task_id.to_string()));
    insert("spec_rev_id", Value::String(grant.spec_rev_id.to_string()));
    insert("artifact_uri", Value::String(grant.artifact_uri.clone()));
    insert(
        "artifact_hash",
        Value::String(grant.artifact_hash.to_string()),
    );
    insert(
        "attestation_ids",
        Value::Array(
            sorted_unique(&grant.attestation_ids)
                .iter()
                .map(ToString::to_string)
                .map(Value::String)
                .collect(),
        ),
    );
    insert("mode", Value::String(grant.mode.to_string()));
    insert(
        "override_reasons_json",
        grant.override_reasons.clone().unwrap_or(Value::Null),
    );
    insert(
        "approved_by",
        grant.approved_by.clone().map_or(Value::Null, Value::String),
    );
    insert("prev_hash", Value::String(grant.prev_hash.clone()));
    insert("issued_at", Value::String(grant.issued_at.to_string()));
    Value::Object(object)
}

/// Digest without shape validation: verification compares digests before
/// shape, so an altered mode/reason/proof set reports as a digest mismatch.
fn recomputed_digest(grant: &Grant) -> Result<Sha256Hex, CanonicalError> {
    canonical_digest(&grant_canonical_value(grant))
}

/// Lowercase SHA-256 of the RFC 8785 encoding of [`grant_canonical_value`],
/// with no delimiters. Rejects a mode/override-reasons shape the schema
/// CHECK would reject, so a stored grant is never sealed over it.
pub fn grant_hash(grant: &Grant) -> Result<Sha256Hex, GrantError> {
    if !valid_override_shape(grant.mode, grant.override_reasons.as_ref()) {
        return Err(GrantError::InvalidOverrideReasons);
    }
    Ok(recomputed_digest(grant)?)
}

fn digits_of(key: &GrtKey) -> String {
    let text = key.to_string();
    match text.strip_prefix("GRT-") {
        Some(digits) => digits.to_string(),
        None => text,
    }
}

fn key_from_digits(digits: &str) -> Option<GrtKey> {
    format!("GRT-{digits}").parse().ok()
}

/// Decimal successor preserving the padded width, growing past it at
/// 999 -> 1000. Never parses to an integer, so no width can overflow.
fn successor(digits: &str) -> String {
    let mut bytes: Vec<u8> = digits.bytes().collect();
    let mut i = bytes.len();
    loop {
        if i == 0 {
            bytes.insert(0, b'1');
            return String::from_utf8(bytes).unwrap_or_else(|_| "1".to_string());
        }
        i -= 1;
        match bytes[i] {
            b'0'..=b'8' => {
                bytes[i] += 1;
                return String::from_utf8(bytes).unwrap_or_else(|_| "1".to_string());
            }
            b'9' => bytes[i] = b'0',
            _ => return String::from_utf8(bytes).unwrap_or_else(|_| "1".to_string()),
        }
    }
}

fn broken(key: &GrtKey, reason: BrokenReason) -> BrokenGrant {
    BrokenGrant {
        grant_key: Some(key.clone()),
        reason,
    }
}

fn verify(
    grants: &[Grant],
    bindings: &[AttestationBinding],
    target: &GrtKey,
    absent: BrokenReason,
) -> Result<VerifiedChain, BrokenGrant> {
    let mut ordered: Vec<&Grant> = grants
        .iter()
        .filter(|grant| grant.grant_key <= *target)
        .collect();
    ordered.sort_by(|a, b| a.grant_key.cmp(&b.grant_key));

    let mut expected = "001".to_string();
    let mut previous: Option<&Grant> = None;
    let mut project: Option<&ProjectId> = None;
    let mut verified_count = 0usize;

    for grant in ordered {
        if previous.is_some_and(|prev| prev.grant_key == grant.grant_key) {
            return Err(broken(
                &grant.grant_key,
                BrokenReason::DuplicateKey {
                    key: grant.grant_key.clone(),
                },
            ));
        }
        if digits_of(&grant.grant_key) != expected {
            let expected_key =
                key_from_digits(&expected).unwrap_or_else(|| grant.grant_key.clone());
            return Err(BrokenGrant {
                grant_key: Some(expected_key.clone()),
                reason: BrokenReason::MissingLink {
                    expected: expected_key,
                },
            });
        }
        match &project {
            None => project = Some(&grant.project_id),
            Some(first) if **first != grant.project_id => {
                return Err(broken(
                    &grant.grant_key,
                    BrokenReason::ProjectMismatch {
                        key: grant.grant_key.clone(),
                    },
                ));
            }
            Some(_) => {}
        }
        match previous {
            None if grant.prev_hash != GENESIS => {
                return Err(broken(&grant.grant_key, BrokenReason::BadGenesis));
            }
            Some(prev) if grant.prev_hash != prev.grant_hash.as_str() => {
                return Err(broken(&grant.grant_key, BrokenReason::BrokenPreviousLink));
            }
            _ => {}
        }
        match recomputed_digest(grant) {
            Ok(digest) if digest == grant.grant_hash => {}
            _ => {
                return Err(broken(&grant.grant_key, BrokenReason::DigestMismatch));
            }
        }
        if !valid_override_shape(grant.mode, grant.override_reasons.as_ref()) {
            return Err(broken(
                &grant.grant_key,
                BrokenReason::InvalidOverrideReasons,
            ));
        }
        for attestation_id in sorted_unique(&grant.attestation_ids) {
            match bindings
                .iter()
                .find(|binding| binding.attestation_id == attestation_id)
            {
                None => {
                    return Err(broken(
                        &grant.grant_key,
                        BrokenReason::ProofBindingMissing { attestation_id },
                    ));
                }
                Some(binding)
                    if binding.task_id != grant.task_id
                        || binding.spec_rev_id != grant.spec_rev_id
                        || binding.artifact_hash != grant.artifact_hash =>
                {
                    return Err(broken(
                        &grant.grant_key,
                        BrokenReason::ProofBindingMismatch { attestation_id },
                    ));
                }
                Some(_) => {}
            }
        }
        expected = successor(&expected);
        previous = Some(grant);
        verified_count += 1;
    }

    match previous {
        Some(last) if last.grant_key == *target => Ok(VerifiedChain {
            verified_count,
            tip: target.clone(),
        }),
        _ => Err(BrokenGrant {
            grant_key: Some(target.clone()),
            reason: absent,
        }),
    }
}

/// Verify GENESIS through `requested`, inclusive. Grants after the
/// requested key are not examined.
pub fn verify_through(
    grants: &[Grant],
    bindings: &[AttestationBinding],
    requested: &GrtKey,
) -> Result<VerifiedChain, BrokenGrant> {
    verify(
        grants,
        bindings,
        requested,
        BrokenReason::RequestedKeyAbsent {
            key: requested.clone(),
        },
    )
}

/// Verify GENESIS through the counter `tip`, inclusive.
pub fn verify_tip(
    grants: &[Grant],
    bindings: &[AttestationBinding],
    tip: &GrtKey,
) -> Result<VerifiedChain, BrokenGrant> {
    verify(
        grants,
        bindings,
        tip,
        BrokenReason::MissingTip {
            tip: Some(tip.clone()),
        },
    )
}

/// Verify GENESIS through the highest grant key present (the observed
/// counter tip). An empty chain has no tip to verify through.
pub fn verify_to_tip(
    grants: &[Grant],
    bindings: &[AttestationBinding],
) -> Result<VerifiedChain, BrokenGrant> {
    match grants.iter().max_by(|a, b| a.grant_key.cmp(&b.grant_key)) {
        Some(tip) => verify_tip(grants, bindings, &tip.grant_key),
        None => Err(BrokenGrant {
            grant_key: None,
            reason: BrokenReason::MissingTip { tip: None },
        }),
    }
}

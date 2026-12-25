//! Injected identity, time and inert values (05-data-schema §§2–4).
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{cmp::Ordering, collections::BTreeSet, fmt, str::FromStr};
use thiserror::Error;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

/// Invalid domain input (schema §§2–4).
#[derive(Debug, Error)]
pub enum TypeError {
    #[error("expected an uppercase 26-character ULID")]
    InvalidId,
    #[error(
        "expected {0}- followed by a positive decimal padded to width three only when necessary"
    )]
    InvalidKey(&'static str),
    #[error("expected UTC timestamp with millisecond precision")]
    InvalidTimestamp,
    #[error("unknown {0} value")]
    InvalidVariant(&'static str),
    #[error("expected a finite threshold in [0, 1]")]
    InvalidThreshold,
    #[error("borderline_min exceeds threshold")]
    ReversedBand,
    #[error("EVAL requires a threshold")]
    MissingThreshold,
    #[error("only EVAL allows threshold or borderline_min")]
    UnexpectedThreshold,
    #[error("at least one AC required")]
    EmptySet,
    #[error("duplicate AC key")]
    DuplicateAc,
    #[error("invalid JSON value: {0}")]
    InvalidJson(#[from] serde_json::Error),
}

// Use the same parser for both the text and JSON boundaries.
macro_rules! string_wire {
    ($name:ident) => {
        impl Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                s.collect_str(self)
            }
        }
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                String::deserialize(d)?
                    .parse()
                    .map_err(serde::de::Error::custom)
            }
        }
    };
}

fn valid_id(s: &str) -> bool {
    s.len() == 26
        && s.as_bytes()[0] <= b'7'
        && s.bytes()
            .all(|b| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&b))
}

fn valid_time(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 24
        && b[10] == b'T'
        // Rfc3339 can normalize leap seconds instead of rejecting them.
        && &b[17..19] != b"60"
        && b[19] == b'.'
        && b[23] == b'Z'
        && OffsetDateTime::parse(s, &Rfc3339).is_ok()
}

macro_rules! validated_text {
    ($name:ident, $check:ident, $err:ident, $doc:literal) => {
        #[doc = $doc]
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub struct $name(String);

        impl FromStr for $name {
            type Err = TypeError;
            fn from_str(s: &str) -> Result<Self, Self::Err> {
                if !$check(s) {
                    return Err(TypeError::$err);
                }
                Ok(Self(s.into()))
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        string_wire!($name);
    };
}

macro_rules! id {
    ($name:ident) => {
        validated_text!($name, valid_id, InvalidId, "Injected ULID (schema §2).");
    };
}

id!(ProjectId);
id!(RefId);
id!(SpecId);
id!(SpecRevisionId);
id!(RequirementId);
id!(CriterionId);
id!(TaskId);
id!(AttestationId);
id!(AttentionId);
id!(GrantId);
id!(WebhookId);

validated_text!(
    Timestamp,
    valid_time,
    InvalidTimestamp,
    "UTC instant with exactly three fractional digits (schema §2)."
);

// Canonical width makes length-first comparison numeric without integer conversion.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Counter(String);
impl Counter {
    fn parse(s: &str, prefix: &'static str) -> Result<Self, TypeError> {
        let digits = s
            .strip_prefix(prefix)
            .and_then(|v| v.strip_prefix('-'))
            .ok_or(TypeError::InvalidKey(prefix))?;
        if digits.len() < 3
            || !digits.bytes().all(|b| b.is_ascii_digit())
            || digits == "000"
            || (digits.len() > 3 && digits.starts_with('0'))
        {
            return Err(TypeError::InvalidKey(prefix));
        }
        Ok(Self(digits.into()))
    }
}
impl Ord for Counter {
    fn cmp(&self, other: &Self) -> Ordering {
        let (a, b) = (&self.0, &other.0);
        a.len().cmp(&b.len()).then_with(|| a.cmp(b))
    }
}
impl PartialOrd for Counter {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

macro_rules! key {
    ($name:ident, $prefix:literal) => {
        #[doc = concat!($prefix, " key ordered by numeric value (schema §2).")]
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
        pub struct $name(Counter);

        impl FromStr for $name {
            type Err = TypeError;
            fn from_str(s: &str) -> Result<Self, Self::Err> {
                Counter::parse(s, $prefix).map(Self)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}-{}", $prefix, self.0.0)
            }
        }

        string_wire!($name);
    };
}

key!(RefKey, "REF");
key!(SpecKey, "SPEC");
key!(ReqKey, "REQ");
key!(AcKey, "AC");
key!(TaskKey, "TASK");
key!(AttKey, "ATT");
key!(AtnKey, "ATN");
key!(GrtKey, "GRT");
key!(WhKey, "WH");

macro_rules! vocabulary {
    ($name:ident { $($variant:ident => $wire:literal),+ $(,)? }) => {
        #[doc = concat!(stringify!($name), " with exact schema §3 spellings.")]
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub enum $name { $($variant),+ }

        impl FromStr for $name {
            type Err = TypeError;
            fn from_str(s: &str) -> Result<Self, Self::Err> {
                match s {
                    $($wire => Ok(Self::$variant),)+
                    _ => Err(TypeError::InvalidVariant(stringify!($name))),
                }
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(match self { $(Self::$variant => $wire),+ })
            }
        }

        string_wire!($name);
    };
}

vocabulary!(SpecStatus {
    Draft => "DRAFT",
    Approved => "APPROVED",
    Superseded => "SUPERSEDED",
});

vocabulary!(CriterionKind {
    Spec => "SPEC",
    Deterministic => "DETERMINISTIC",
    Eval => "EVAL",
    Human => "HUMAN",
});

vocabulary!(RiskLevel {
    Low => "low",
    Medium => "medium",
    High => "high",
});

vocabulary!(TaskState {
    Draft => "DRAFT",
    Ready => "READY",
    Dispatched => "DISPATCHED",
    InProgress => "IN_PROGRESS",
    Submitted => "SUBMITTED",
    Evaluating => "EVALUATING",
    NeedsAttention => "NEEDS_ATTENTION",
    Delivered => "DELIVERED",
    Rejected => "REJECTED",
    Canceled => "CANCELED",
});

vocabulary!(AttestationStatus {
    Pass => "PASS",
    Fail => "FAIL",
    Borderline => "BORDERLINE",
});

vocabulary!(AttentionReason {
    LowRiskRequired => "LOW_RISK_REQUIRED",
    FlagNotAllowed => "FLAG_NOT_ALLOWED",
    HumanCriterion => "HUMAN_CRITERION",
    GateFailed => "GATE_FAILED",
    EvalBorderline => "EVAL_BORDERLINE",
    MissingEvidence => "MISSING_EVIDENCE",
    StaleEvidence => "STALE_EVIDENCE",
    AmbiguityFlagged => "AMBIGUITY_FLAGGED",
    TriesUsed => "TRIES_USED",
    SpecDrift => "SPEC_DRIFT",
});

vocabulary!(AttentionStatus {
    Open => "OPEN",
    Resolved => "RESOLVED",
});

vocabulary!(AttentionDecision {
    Approve => "APPROVE",
    RequestRevision => "REQUEST_REVISION",
    Reject => "REJECT",
    RepinSpec => "REPIN_SPEC",
    Cancel => "CANCEL",
});

vocabulary!(GrantMode {
    Auto => "AUTO",
    HumanApproved => "HUMAN_APPROVED",
    HumanOverride => "HUMAN_OVERRIDE",
});

vocabulary!(ActorSource {
    Cli => "cli",
    Mcp => "mcp",
    Http => "http",
    Web => "web",
    System => "system",
});

vocabulary!(WebhookStatus {
    Pending => "PENDING",
    Delivering => "DELIVERING",
    Sent => "SENT",
    Dead => "DEAD",
});

/// Finite unit interval (schema §4, criteria).
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(try_from = "f64")]
pub struct Threshold(f64);
impl Threshold {
    /// Validate a threshold or lower bound.
    pub fn new(value: f64) -> Result<Self, TypeError> {
        if !(0.0..=1.0).contains(&value) {
            return Err(TypeError::InvalidThreshold);
        }
        Ok(Self(if value == 0.0 { 0.0 } else { value }))
    }
    /// Validated numeric value.
    pub fn value(self) -> f64 {
        self.0
    }
}
impl TryFrom<f64> for Threshold {
    type Error = TypeError;
    fn try_from(value: f64) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

/// EVAL threshold and optional inclusive lower bound (schema §4, criteria).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "BandFields")]
pub struct Band {
    threshold: Threshold,
    borderline_min: Option<Threshold>,
}
impl Band {
    /// Validate the ordering of the bounds.
    pub fn new(threshold: Threshold, borderline_min: Option<Threshold>) -> Result<Self, TypeError> {
        if borderline_min.is_some_and(|min| min > threshold) {
            return Err(TypeError::ReversedBand);
        }
        Ok(Self {
            threshold,
            borderline_min,
        })
    }
    /// Required upper bound.
    pub fn threshold(self) -> Threshold {
        self.threshold
    }
    /// Optional lower bound.
    pub fn borderline_min(self) -> Option<Threshold> {
        self.borderline_min
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BandFields {
    threshold: Threshold,
    borderline_min: Option<Threshold>,
}
impl TryFrom<BandFields> for Band {
    type Error = TypeError;
    fn try_from(v: BandFields) -> Result<Self, Self::Error> {
        Self::new(v.threshold, v.borderline_min)
    }
}

/// Inert criterion data, never an executable rule (schema §4, criteria).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "RuleFields")]
pub struct CriterionRule {
    kind: CriterionKind,
    #[serde(flatten)]
    band: Option<Band>,
    rule_json: Map<String, Value>,
}
impl CriterionRule {
    /// Require a threshold only for EVAL and forbid both bounds otherwise.
    pub fn new(
        kind: CriterionKind,
        threshold: Option<Threshold>,
        borderline_min: Option<Threshold>,
        rule_json: Map<String, Value>,
    ) -> Result<Self, TypeError> {
        let band = match (kind, threshold, borderline_min) {
            (CriterionKind::Eval, Some(t), min) => Some(Band::new(t, min)?),
            (CriterionKind::Eval, None, _) => return Err(TypeError::MissingThreshold),
            (_, None, None) => None,
            _ => return Err(TypeError::UnexpectedThreshold),
        };
        Ok(Self {
            kind,
            band,
            rule_json,
        })
    }
    /// Criterion category.
    pub fn kind(&self) -> CriterionKind {
        self.kind
    }
    /// Present precisely for EVAL.
    pub fn band(&self) -> Option<Band> {
        self.band
    }
    /// Uninterpreted object.
    pub fn rule_json(&self) -> &Map<String, Value> {
        &self.rule_json
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuleFields {
    kind: CriterionKind,
    threshold: Option<Threshold>,
    borderline_min: Option<Threshold>,
    #[serde(default)]
    rule_json: Map<String, Value>,
}
impl TryFrom<RuleFields> for CriterionRule {
    type Error = TypeError;
    fn try_from(v: RuleFields) -> Result<Self, Self::Error> {
        Self::new(v.kind, v.threshold, v.borderline_min, v.rule_json)
    }
}

/// Nonempty AC selection in key order (schema §4, task planning).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<AcKey>")]
pub struct AcSet(BTreeSet<AcKey>);
impl AcSet {
    /// Reject duplicates before they can be silently deduplicated.
    pub fn new(keys: Vec<AcKey>) -> Result<Self, TypeError> {
        if keys.is_empty() {
            return Err(TypeError::EmptySet);
        }
        let mut set = BTreeSet::new();
        for key in keys {
            if !set.insert(key) {
                return Err(TypeError::DuplicateAc);
            }
        }
        Ok(Self(set))
    }
    /// Borrow the validated selection.
    pub fn keys(&self) -> &BTreeSet<AcKey> {
        &self.0
    }
}
impl TryFrom<Vec<AcKey>> for AcSet {
    type Error = TypeError;
    fn try_from(keys: Vec<AcKey>) -> Result<Self, Self::Error> {
        Self::new(keys)
    }
}

// Composite values and numbers use their JSON representation as text.
macro_rules! json_text {
    ($name:ident) => {
        impl FromStr for $name {
            type Err = TypeError;
            fn from_str(s: &str) -> Result<Self, Self::Err> {
                serde_json::from_str(s).map_err(TypeError::InvalidJson)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&serde_json::to_string(self).map_err(|_| fmt::Error)?)
            }
        }
    };
}

json_text!(Threshold);
json_text!(Band);
json_text!(CriterionRule);
json_text!(AcSet);

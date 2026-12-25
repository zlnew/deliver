//! Pure economic-triage oracle (REQ-DLV-011).
//!
//! No I/O, clock, randomness or logging. Inputs are plain values and the
//! output is a decision value; effects are described, never executed.
//!
//! Reason order in a finalized [`Triage::NeedsAttention`] is: `SPEC_DRIFT`,
//! `AMBIGUITY_FLAGGED`, then per-criterion reasons in gate order
//! SPEC -> DETERMINISTIC -> EVAL (criteria in AC-key order within a gate),
//! then a single `HUMAN_CRITERION`, then asking flags or `LOW_RISK_REQUIRED`. Every
//! applicable reason is reported; evaluation never short-circuits.
use crate::types::{
    AcKey, AttentionReason, AttestationStatus, Band, CriterionKind, CriterionRule, RiskLevel,
};
use std::collections::BTreeSet;
use thiserror::Error;

/// A pinned criterion as inert data.
#[derive(Debug, Clone, PartialEq)]
pub struct CriterionInput {
    pub ac_key: AcKey,
    pub rule: CriterionRule,
}

/// One receipt offered as proof for a criterion.
///
/// `fresh` means active and bound to the task's current artifact hash and
/// spec pin (not voided, not stale). A criterion with entries but no fresh
/// entry is stale-only; a criterion with no entry at all is missing.
#[derive(Debug, Clone, PartialEq)]
pub struct ProofInput {
    pub ac_key: AcKey,
    pub status: AttestationStatus,
    pub score: Option<f64>,
    pub fresh: bool,
}

/// Snapshot evaluated by [`evaluate`].
#[derive(Debug, Clone, PartialEq)]
pub struct EvaluationInput {
    pub risk: RiskLevel,
    /// None for tasks outside a flow.
    pub flow_flags: Option<Vec<crate::flow::ReportedFlag>>,
    pub ambiguity_flag: bool,
    pub drift_flag: bool,
    pub criteria: Vec<CriterionInput>,
    pub proofs: Vec<ProofInput>,
}

/// One stop reason, in gate order within the enclosing list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GateReason {
    pub reason: AttentionReason,
    pub flag: Option<crate::flow::ReportedFlag>,
    pub ac_key: Option<AcKey>,
}

/// Triage outcome for one evaluation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Triage {
    /// Partial passing evidence only: keep collecting receipts.
    Waiting { awaiting: Vec<AcKey> },
    /// Low risk, clear flags, no HUMAN criterion, complete fresh PASS.
    Auto,
    /// Finalize into the attention queue with every applicable reason.
    NeedsAttention { reasons: Vec<GateReason> },
}

/// Contradictory or malformed proof cannot be evaluated.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum PolicyError {
    #[error("at least one pinned criterion is required")]
    EmptyCriteria,
    #[error("duplicate fresh proof for {ac_key}")]
    DuplicateFreshProof { ac_key: AcKey },
    #[error("proof for unlinked criterion {ac_key}")]
    UnlinkedProof { ac_key: AcKey },
    #[error("proof for human criterion {ac_key}")]
    ReceiptForHuman { ac_key: AcKey },
    #[error("receipt status contradicts its score for {ac_key}")]
    ContradictoryReceipt { ac_key: AcKey },
    #[error("receipt score is missing, non-finite or out of range for {ac_key}")]
    InvalidScore { ac_key: AcKey },
}

/// Map an EVAL score under a band: strictly above the threshold passes, the
/// inclusive configured band is borderline, everything else fails.
/// Returns `None` for a non-finite or out-of-range score.
pub fn classify_eval(band: Band, score: f64) -> Option<AttestationStatus> {
    if !score.is_finite() || !(0.0..=1.0).contains(&score) {
        return None;
    }
    let threshold = band.threshold().value();
    if score > threshold {
        Some(AttestationStatus::Pass)
    } else if band
        .borderline_min()
        .is_some_and(|min| score >= min.value())
    {
        Some(AttestationStatus::Borderline)
    } else {
        Some(AttestationStatus::Fail)
    }
}

/// Validate one receipt against its criterion and return its effective
/// status (which, for EVAL, must equal the classified score).
pub fn validate_receipt(
    criterion: &CriterionInput,
    proof: &ProofInput,
) -> Result<AttestationStatus, PolicyError> {
    let ac_key = proof.ac_key.clone();
    match criterion.rule.kind() {
        CriterionKind::Human => Err(PolicyError::ReceiptForHuman { ac_key }),
        CriterionKind::Spec | CriterionKind::Deterministic => {
            if proof.score.is_some() || proof.status == AttestationStatus::Borderline {
                Err(PolicyError::ContradictoryReceipt { ac_key })
            } else {
                Ok(proof.status)
            }
        }
        CriterionKind::Eval => {
            let Some(score) = proof.score else {
                return Err(PolicyError::InvalidScore { ac_key });
            };
            let Some(band) = criterion.rule.band() else {
                return Err(PolicyError::InvalidScore { ac_key });
            };
            match classify_eval(band, score) {
                None => Err(PolicyError::InvalidScore { ac_key }),
                Some(classified) if classified == proof.status => Ok(classified),
                Some(_) => Err(PolicyError::ContradictoryReceipt { ac_key }),
            }
        }
    }
}

/// Kind rank for gate ordering (SPEC, DETERMINISTIC, EVAL, HUMAN).
fn gate_rank(kind: CriterionKind) -> u8 {
    match kind {
        CriterionKind::Spec => 0,
        CriterionKind::Deterministic => 1,
        CriterionKind::Eval => 2,
        CriterionKind::Human => 3,
    }
}

fn reason(reason: AttentionReason, ac_key: &AcKey) -> GateReason {
    GateReason {
        flag: None,
        reason,
        ac_key: Some(ac_key.clone()),
    }
}

/// Evaluate triage in SPEC -> DETERMINISTIC -> EVAL -> HUMAN order,
/// reporting every applicable reason. `explicit` finalizes missing gates.
pub fn evaluate(input: &EvaluationInput, explicit: bool) -> Result<Triage, PolicyError> {
    if input.criteria.is_empty() {
        return Err(PolicyError::EmptyCriteria);
    }
    let linked: BTreeSet<&AcKey> = input.criteria.iter().map(|c| &c.ac_key).collect();
    for proof in &input.proofs {
        if !linked.contains(&proof.ac_key) {
            return Err(PolicyError::UnlinkedProof {
                ac_key: proof.ac_key.clone(),
            });
        }
    }
    // HUMAN criteria never accept receipts/proofs; reject deterministically
    // (first such proof in input order) instead of silently ignoring it.
    for proof in &input.proofs {
        let is_human = input
            .criteria
            .iter()
            .any(|c| c.ac_key == proof.ac_key && c.rule.kind() == CriterionKind::Human);
        if is_human {
            return Err(PolicyError::ReceiptForHuman {
                ac_key: proof.ac_key.clone(),
            });
        }
    }

    let mut criteria: Vec<&CriterionInput> = input.criteria.iter().collect();
    criteria.sort_by(|a, b| {
        gate_rank(a.rule.kind())
            .cmp(&gate_rank(b.rule.kind()))
            .then_with(|| a.ac_key.cmp(&b.ac_key))
    });

    // Duplicate fresh proof is rejected before consistency validation.
    for criterion in &criteria {
        let fresh = input
            .proofs
            .iter()
            .filter(|p| p.ac_key == criterion.ac_key && p.fresh)
            .count();
        if fresh > 1 {
            return Err(PolicyError::DuplicateFreshProof {
                ac_key: criterion.ac_key.clone(),
            });
        }
    }

    let mut reasons = Vec::new();
    if input.drift_flag {
        reasons.push(GateReason {
            flag: None,
            reason: AttentionReason::SpecDrift,
            ac_key: None,
        });
    }
    if input.ambiguity_flag {
        reasons.push(GateReason {
            flag: None,
            reason: AttentionReason::AmbiguityFlagged,
            ac_key: None,
        });
    }

    let mut awaiting = Vec::new();
    let mut has_machine = false;
    let mut machine_complete = true;
    let mut stopped = input.drift_flag || input.ambiguity_flag;
    for criterion in &criteria {
        if criterion.rule.kind() == CriterionKind::Human {
            continue;
        }
        has_machine = true;
        let fresh_proof = input
            .proofs
            .iter()
            .find(|p| p.ac_key == criterion.ac_key && p.fresh);
        match fresh_proof {
            None => {
                machine_complete = false;
                awaiting.push(criterion.ac_key.clone());
                let stale = input.proofs.iter().any(|p| p.ac_key == criterion.ac_key);
                reasons.push(reason(
                    if stale {
                        AttentionReason::StaleEvidence
                    } else {
                        AttentionReason::MissingEvidence
                    },
                    &criterion.ac_key,
                ));
            }
            Some(proof) => match validate_receipt(criterion, proof)? {
                AttestationStatus::Pass => {}
                AttestationStatus::Fail => {
                    stopped = true;
                    reasons.push(reason(AttentionReason::GateFailed, &criterion.ac_key));
                }
                AttestationStatus::Borderline => {
                    stopped = true;
                    reasons.push(reason(AttentionReason::EvalBorderline, &criterion.ac_key));
                }
            },
        }
    }

    // Only partial passing evidence waits; an explicit evaluation (or any
    // immediate stop: FAIL, BORDERLINE, drift, ambiguity) finalizes. With
    // no machine criteria at all, only an explicit evaluation finalizes.
    if !explicit && !stopped && (!machine_complete || !has_machine) {
        let awaiting = if has_machine {
            awaiting
        } else {
            criteria
                .iter()
                .filter(|c| c.rule.kind() == CriterionKind::Human)
                .map(|c| c.ac_key.clone())
                .collect()
        };
        return Ok(Triage::Waiting { awaiting });
    }

    if criteria
        .iter()
        .any(|c| c.rule.kind() == CriterionKind::Human)
    {
        reasons.push(GateReason {
            flag: None,
            reason: AttentionReason::HumanCriterion,
            ac_key: None,
        });
    }
    if let Some(flags) = &input.flow_flags {
        for flag in flags.iter().filter(|f| f.ask) {
            reasons.push(GateReason {
                reason: AttentionReason::FlagNotAllowed,
                ac_key: None,
                flag: Some(flag.clone()),
            });
        }
    } else if input.risk != RiskLevel::Low {
        reasons.push(GateReason {
            flag: None,
            reason: AttentionReason::LowRiskRequired,
            ac_key: None,
        });
    }

    if reasons.is_empty() {
        Ok(Triage::Auto)
    } else {
        Ok(Triage::NeedsAttention { reasons })
    }
}

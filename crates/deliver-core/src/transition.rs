//! Pure lifecycle transitions (REQ-DLV-006, 008, 009, 010, 012, 013).
//!
//! Guards a transition and returns the effects a store should apply, in
//! SPEC -> DETERMINISTIC -> EVAL -> HUMAN order. Effects are never executed
//! here and the input snapshot is never mutated, accepted or rejected.
//!
//! Terminal states (`DELIVERED`, `REJECTED`, `CANCELED`) are immutable.
//! Cancellation is allowed from every nonterminal state with confirmation.
//! Ambiguity can be flagged only on a claimed task (`IN_PROGRESS`,
//! `SUBMITTED`, `EVALUATING`); receipts bind only from `SUBMITTED` /
//! `EVALUATING`, are machine-only and must match the current artifact.
//! During `SPEC_DRIFT` only `CANCEL` and a confirmed `REPIN_SPEC` to the
//! latest approved revision with valid replacement ACs may resolve.
use crate::policy::{
    CriterionInput, EvaluationInput, GateReason, PolicyError, ProofInput, Triage, evaluate,
    validate_receipt,
};
use crate::types::{AcKey, AttentionDecision, AttentionReason, GrantMode, RiskLevel, TaskState};

/// Task snapshot the oracle guards against.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskSnapshot {
    pub state: TaskState,
    pub risk: RiskLevel,
    /// None for tasks outside a flow.
    pub flow_flags: Option<Vec<crate::flow::ReportedFlag>>,
    pub criteria: Vec<CriterionInput>,
    pub proofs: Vec<ProofInput>,
    pub ambiguity_flag: bool,
    pub drift_flag: bool,
    pub artifact_bound: bool,
    pub claimed: bool,
    pub dependencies_delivered: bool,
}

/// Which action was attempted (for rejection reporting).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionKind {
    Ready,
    Dispatch,
    Claim,
    SubmitArtifact,
    FlagAmbiguity,
    SubmitReceipt,
    Evaluate,
    Cancel,
    ResolveAttention,
}

/// Attention resolution inputs. `override_flag` is `Some` when the caller
/// supplied the field at all: presence on a non-APPROVE decision is rejected
/// even when `false` (the MCP contract for `attention_resolve`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolveInput {
    pub decision: AttentionDecision,
    pub override_flag: Option<bool>,
    pub comment_nonblank: bool,
    pub confirmed: bool,
    pub repin_fields_present: bool,
    pub repin_to_latest_approved: bool,
    pub repin_ac_keys_valid: bool,
}

/// An action the store applies atomically after acceptance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    VoidActiveReceipts,
    SupersedePreviousReceipt { ac_key: AcKey },
    SetAmbiguityFlag,
    ClearAmbiguity,
    ClearClaimAndArtifact,
    ClearDrift,
    OpenOrUpdateAttention { reasons: Vec<GateReason> },
    ResolveOpenAttention { decision: AttentionDecision },
    SealOverrideReasons { reasons: Vec<GateReason> },
    IssueGrant { mode: GrantMode },
}

/// Why a transition was rejected, in deterministic order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RejectReason {
    TerminalState(TaskState),
    InvalidTransition {
        state: TaskState,
        action: ActionKind,
    },
    ConfirmationRequired,
    DependenciesUnmet,
    SpecDriftBlocks,
    ArtifactNotBound,
    AmbiguityBlocksNormalApproval,
    GateReason(GateReason),
    OverridePresentOnNonApprove,
    OverrideCommentRequired,
    OverrideNothingToSeal,
    RepinFieldsOnNonRepin,
    RepinFieldsRequired,
    RepinRequiresDrift,
    RepinRequiresLatestApproved,
    RepinRequiresValidAcKeys,
    RequestRevisionRequiresClaim,
    SubmitAmbiguityRequiresSummary,
    ReceiptUnbound,
    ReceiptUnlinked {
        ac_key: AcKey,
    },
    ReceiptForHuman {
        ac_key: AcKey,
    },
    ReceiptContradictory {
        ac_key: AcKey,
    },
    ReceiptInvalidScore {
        ac_key: AcKey,
    },
    DuplicateFreshProof {
        ac_key: AcKey,
    },
    EmptyCriteria,
}

/// An attempted action.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Ready,
    Dispatch,
    Claim,
    SubmitArtifact {
        hash_changed: bool,
        ambiguity: bool,
        summary_nonblank: bool,
    },
    FlagAmbiguity,
    SubmitReceipt {
        proof: ProofInput,
        bound_to_current: bool,
    },
    Evaluate {
        explicit: bool,
    },
    Cancel {
        confirmed: bool,
    },
    ResolveAttention(ResolveInput),
}

/// Guard outcome: an accepted target state with effects, or ordered reasons.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Accepted { to: TaskState, effects: Vec<Effect> },
    Rejected { reasons: Vec<RejectReason> },
}

impl Action {
    /// Kind tag for rejection reporting.
    pub fn kind(&self) -> ActionKind {
        match self {
            Action::Ready => ActionKind::Ready,
            Action::Dispatch => ActionKind::Dispatch,
            Action::Claim => ActionKind::Claim,
            Action::SubmitArtifact { .. } => ActionKind::SubmitArtifact,
            Action::FlagAmbiguity => ActionKind::FlagAmbiguity,
            Action::SubmitReceipt { .. } => ActionKind::SubmitReceipt,
            Action::Evaluate { .. } => ActionKind::Evaluate,
            Action::Cancel { .. } => ActionKind::Cancel,
            Action::ResolveAttention(_) => ActionKind::ResolveAttention,
        }
    }
}

fn accepted(to: TaskState, effects: Vec<Effect>) -> Decision {
    Decision::Accepted { to, effects }
}

fn rejected(reasons: Vec<RejectReason>) -> Decision {
    Decision::Rejected { reasons }
}

fn invalid(task: &TaskSnapshot, action: &Action) -> Decision {
    rejected(vec![RejectReason::InvalidTransition {
        state: task.state,
        action: action.kind(),
    }])
}

fn map_policy_error(error: PolicyError) -> RejectReason {
    match error {
        PolicyError::ContradictoryReceipt { ac_key } => {
            RejectReason::ReceiptContradictory { ac_key }
        }
        PolicyError::InvalidScore { ac_key } => RejectReason::ReceiptInvalidScore { ac_key },
        PolicyError::DuplicateFreshProof { ac_key } => RejectReason::DuplicateFreshProof { ac_key },
        PolicyError::UnlinkedProof { ac_key } => RejectReason::ReceiptUnlinked { ac_key },
        PolicyError::ReceiptForHuman { ac_key } => RejectReason::ReceiptForHuman { ac_key },
        PolicyError::EmptyCriteria => RejectReason::EmptyCriteria,
    }
}

fn evaluation_input(task: &TaskSnapshot) -> EvaluationInput {
    EvaluationInput {
        flow_flags: task.flow_flags.clone(),
        risk: task.risk,
        ambiguity_flag: task.ambiguity_flag,
        drift_flag: task.drift_flag,
        criteria: task.criteria.clone(),
        proofs: task.proofs.clone(),
    }
}

/// Apply a triage outcome, prefixing any receipt effects (supersession).
fn triage_decision(task: &TaskSnapshot, explicit: bool, mut effects: Vec<Effect>) -> Decision {
    match evaluate(&evaluation_input(task), explicit) {
        Err(error) => rejected(vec![map_policy_error(error)]),
        Ok(Triage::Waiting { .. }) => accepted(TaskState::Evaluating, effects),
        Ok(Triage::Auto) => {
            effects.push(Effect::IssueGrant {
                mode: GrantMode::Auto,
            });
            accepted(TaskState::Delivered, effects)
        }
        Ok(Triage::NeedsAttention { reasons }) => {
            effects.push(Effect::OpenOrUpdateAttention { reasons });
            accepted(TaskState::NeedsAttention, effects)
        }
    }
}

/// Ready/dispatch/claim recheck drift and delivered dependencies.
fn guarded_step(task: &TaskSnapshot, from: TaskState, to: TaskState, action: &Action) -> Decision {
    if task.state != from {
        return invalid(task, action);
    }
    let mut reasons = Vec::new();
    if task.drift_flag {
        reasons.push(RejectReason::SpecDriftBlocks);
    }
    if !task.dependencies_delivered {
        reasons.push(RejectReason::DependenciesUnmet);
    }
    if reasons.is_empty() {
        accepted(to, Vec::new())
    } else {
        rejected(reasons)
    }
}

fn ambiguity_effects() -> Vec<Effect> {
    vec![
        Effect::SetAmbiguityFlag,
        Effect::OpenOrUpdateAttention {
            reasons: vec![GateReason {
                flag: None,
                reason: AttentionReason::AmbiguityFlagged,
                ac_key: None,
            }],
        },
    ]
}

fn is_claimed_state(state: TaskState) -> bool {
    matches!(
        state,
        TaskState::InProgress | TaskState::Submitted | TaskState::Evaluating
    )
}

fn resolve_attention(task: &TaskSnapshot, input: &ResolveInput, action: &Action) -> Decision {
    if task.state != TaskState::NeedsAttention {
        return invalid(task, action);
    }
    let decision = input.decision;
    let mut reasons = Vec::new();
    if !input.confirmed {
        reasons.push(RejectReason::ConfirmationRequired);
    }
    let is_override = input.override_flag == Some(true);
    if input.override_flag.is_some() && decision != AttentionDecision::Approve {
        reasons.push(RejectReason::OverridePresentOnNonApprove);
    }
    if is_override && decision == AttentionDecision::Approve && !input.comment_nonblank {
        reasons.push(RejectReason::OverrideCommentRequired);
    }
    if decision != AttentionDecision::RepinSpec && input.repin_fields_present {
        reasons.push(RejectReason::RepinFieldsOnNonRepin);
    }
    let drift_blocks = task.drift_flag
        && !matches!(
            decision,
            AttentionDecision::Cancel | AttentionDecision::RepinSpec
        );
    if drift_blocks {
        reasons.push(RejectReason::SpecDriftBlocks);
    }

    match decision {
        AttentionDecision::Cancel => {
            if reasons.is_empty() {
                accepted(
                    TaskState::Canceled,
                    vec![Effect::ResolveOpenAttention { decision }],
                )
            } else {
                rejected(reasons)
            }
        }
        AttentionDecision::Reject => {
            if reasons.is_empty() {
                accepted(
                    TaskState::Rejected,
                    vec![Effect::ResolveOpenAttention { decision }],
                )
            } else {
                rejected(reasons)
            }
        }
        AttentionDecision::RequestRevision => {
            if !task.claimed {
                reasons.push(RejectReason::RequestRevisionRequiresClaim);
            }
            if reasons.is_empty() {
                accepted(
                    TaskState::InProgress,
                    vec![
                        Effect::ResolveOpenAttention { decision },
                        Effect::ClearAmbiguity,
                    ],
                )
            } else {
                rejected(reasons)
            }
        }
        AttentionDecision::RepinSpec => {
            if !input.repin_fields_present {
                reasons.push(RejectReason::RepinFieldsRequired);
            }
            if !task.drift_flag {
                reasons.push(RejectReason::RepinRequiresDrift);
            }
            if !input.repin_to_latest_approved {
                reasons.push(RejectReason::RepinRequiresLatestApproved);
            }
            if !input.repin_ac_keys_valid {
                reasons.push(RejectReason::RepinRequiresValidAcKeys);
            }
            if reasons.is_empty() {
                accepted(
                    TaskState::Draft,
                    vec![
                        Effect::ResolveOpenAttention { decision },
                        Effect::VoidActiveReceipts,
                        Effect::ClearClaimAndArtifact,
                        Effect::ClearDrift,
                    ],
                )
            } else {
                rejected(reasons)
            }
        }
        AttentionDecision::Approve => {
            if is_override {
                if !drift_blocks && !task.artifact_bound {
                    reasons.push(RejectReason::ArtifactNotBound);
                }
                let sealed = match evaluate(&evaluation_input(task), true) {
                    Err(error) => {
                        reasons.push(map_policy_error(error));
                        Vec::new()
                    }
                    Ok(Triage::NeedsAttention { reasons }) => reasons,
                    Ok(_) => {
                        reasons.push(RejectReason::OverrideNothingToSeal);
                        Vec::new()
                    }
                };
                if reasons.is_empty() {
                    accepted(
                        TaskState::Delivered,
                        vec![
                            Effect::ResolveOpenAttention { decision },
                            Effect::SealOverrideReasons { reasons: sealed },
                            Effect::IssueGrant {
                                mode: GrantMode::HumanOverride,
                            },
                        ],
                    )
                } else {
                    rejected(reasons)
                }
            } else {
                if !drift_blocks {
                    if !task.artifact_bound {
                        reasons.push(RejectReason::ArtifactNotBound);
                    }
                    if task.ambiguity_flag {
                        reasons.push(RejectReason::AmbiguityBlocksNormalApproval);
                    }
                    match evaluate(&evaluation_input(task), true) {
                        Err(error) => reasons.push(map_policy_error(error)),
                        Ok(Triage::NeedsAttention {
                            reasons: stop_reasons,
                        }) => {
                            for stop in stop_reasons {
                                if matches!(
                                    stop.reason,
                                    AttentionReason::GateFailed
                                        | AttentionReason::MissingEvidence
                                        | AttentionReason::StaleEvidence
                                ) {
                                    reasons.push(RejectReason::GateReason(stop));
                                }
                            }
                        }
                        Ok(_) => {}
                    }
                }
                if reasons.is_empty() {
                    accepted(
                        TaskState::Delivered,
                        vec![
                            Effect::ResolveOpenAttention { decision },
                            Effect::IssueGrant {
                                mode: GrantMode::HumanApproved,
                            },
                        ],
                    )
                } else {
                    rejected(reasons)
                }
            }
        }
    }
}

/// Guard `action` against `task`, returning the decision value.
pub fn transition(task: &TaskSnapshot, action: Action) -> Decision {
    if matches!(
        task.state,
        TaskState::Delivered | TaskState::Rejected | TaskState::Canceled
    ) {
        return rejected(vec![RejectReason::TerminalState(task.state)]);
    }
    match &action {
        Action::Ready => guarded_step(task, TaskState::Draft, TaskState::Ready, &action),
        Action::Dispatch => guarded_step(task, TaskState::Ready, TaskState::Dispatched, &action),
        Action::Claim => guarded_step(task, TaskState::Dispatched, TaskState::InProgress, &action),
        Action::SubmitArtifact {
            hash_changed,
            ambiguity,
            summary_nonblank,
        } => {
            if !is_claimed_state(task.state) {
                return invalid(task, &action);
            }
            if *ambiguity && !summary_nonblank {
                return rejected(vec![RejectReason::SubmitAmbiguityRequiresSummary]);
            }
            let mut effects = Vec::new();
            if *hash_changed {
                effects.push(Effect::VoidActiveReceipts);
            }
            if *ambiguity {
                effects.extend(ambiguity_effects());
                accepted(TaskState::NeedsAttention, effects)
            } else {
                accepted(TaskState::Submitted, effects)
            }
        }
        Action::FlagAmbiguity => {
            if !is_claimed_state(task.state) {
                return invalid(task, &action);
            }
            accepted(TaskState::NeedsAttention, ambiguity_effects())
        }
        Action::SubmitReceipt {
            proof,
            bound_to_current,
        } => {
            if !matches!(task.state, TaskState::Submitted | TaskState::Evaluating) {
                return invalid(task, &action);
            }
            let Some(criterion) = task.criteria.iter().find(|c| c.ac_key == proof.ac_key) else {
                return rejected(vec![RejectReason::ReceiptUnlinked {
                    ac_key: proof.ac_key.clone(),
                }]);
            };
            if criterion.rule.kind() == crate::types::CriterionKind::Human {
                return rejected(vec![RejectReason::ReceiptForHuman {
                    ac_key: proof.ac_key.clone(),
                }]);
            }
            let mut reasons = Vec::new();
            if !bound_to_current {
                reasons.push(RejectReason::ReceiptUnbound);
            }
            if let Err(error) = validate_receipt(criterion, proof) {
                reasons.push(map_policy_error(error));
            }
            if !reasons.is_empty() {
                return rejected(reasons);
            }
            let supersedes = task
                .proofs
                .iter()
                .any(|p| p.ac_key == proof.ac_key && p.fresh);
            let mut updated = task.clone();
            updated
                .proofs
                .retain(|p| !(p.ac_key == proof.ac_key && p.fresh));
            let mut submitted = proof.clone();
            submitted.fresh = true;
            updated.proofs.push(submitted);
            let effects = if supersedes {
                vec![Effect::SupersedePreviousReceipt {
                    ac_key: proof.ac_key.clone(),
                }]
            } else {
                Vec::new()
            };
            triage_decision(&updated, false, effects)
        }
        Action::Evaluate { explicit } => {
            if !matches!(task.state, TaskState::Submitted | TaskState::Evaluating) {
                return invalid(task, &action);
            }
            triage_decision(task, *explicit, Vec::new())
        }
        Action::Cancel { confirmed } => {
            if !confirmed {
                return rejected(vec![RejectReason::ConfirmationRequired]);
            }
            let effects = if task.state == TaskState::NeedsAttention {
                vec![Effect::ResolveOpenAttention {
                    decision: AttentionDecision::Cancel,
                }]
            } else {
                Vec::new()
            };
            accepted(TaskState::Canceled, effects)
        }
        Action::ResolveAttention(input) => resolve_attention(task, input, &action),
    }
}

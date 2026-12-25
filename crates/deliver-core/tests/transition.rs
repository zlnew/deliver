use deliver_core::policy::*;
use deliver_core::transition::*;
use deliver_core::types::*;
use serde_json::Map;

fn ac(n: u32) -> AcKey {
    format!("AC-{n:03}").parse().unwrap()
}
fn crit(key: AcKey, kind: CriterionKind) -> CriterionInput {
    CriterionInput {
        ac_key: key,
        rule: CriterionRule::new(kind, None, None, Map::new()).unwrap(),
    }
}
fn proof(key: AcKey, status: AttestationStatus, score: Option<f64>, fresh: bool) -> ProofInput {
    ProofInput {
        ac_key: key,
        status,
        score,
        fresh,
    }
}
fn gr(reason: AttentionReason, key: Option<AcKey>) -> GateReason {
    GateReason {
        flag: None,
        reason,
        ac_key: key,
    }
}
fn accepted(to: TaskState, effects: Vec<Effect>) -> Decision {
    Decision::Accepted { to, effects }
}
fn rejected(reasons: Vec<RejectReason>) -> Decision {
    Decision::Rejected { reasons }
}
fn resolve(decision: AttentionDecision) -> ResolveInput {
    ResolveInput {
        decision,
        override_flag: None,
        comment_nonblank: false,
        confirmed: true,
        repin_fields_present: false,
        repin_to_latest_approved: false,
        repin_ac_keys_valid: false,
    }
}
fn base() -> TaskSnapshot {
    TaskSnapshot {
        flow_flags: None,
        state: TaskState::NeedsAttention,
        risk: RiskLevel::Low,
        criteria: vec![crit(ac(1), CriterionKind::Spec)],
        proofs: vec![proof(ac(1), AttestationStatus::Pass, None, true)],
        ambiguity_flag: false,
        drift_flag: false,
        artifact_bound: true,
        claimed: true,
        dependencies_delivered: true,
    }
}

// REQ-DLV-012 / AC-DLV-012: normal approval needs complete fresh nonfailed
// evidence (borderline counts), a bound artifact and clear ambiguity/drift.
#[test]
fn ac_dlv_012_normal_approval_guards() {
    use AttentionDecision as D;
    // Complete borderline proof normally approves.
    let mut task = base();
    task.criteria = vec![
        crit(ac(1), CriterionKind::Spec),
        CriterionInput {
            ac_key: ac(3),
            rule: CriterionRule::new(
                CriterionKind::Eval,
                Some(Threshold::new(0.90).unwrap()),
                Some(Threshold::new(0.85).unwrap()),
                Map::new(),
            )
            .unwrap(),
        },
    ];
    task.proofs = vec![
        proof(ac(1), AttestationStatus::Pass, None, true),
        proof(ac(3), AttestationStatus::Borderline, Some(0.87), true),
    ];
    task.risk = RiskLevel::High;
    assert_eq!(
        transition(&task, Action::ResolveAttention(resolve(D::Approve))),
        accepted(
            TaskState::Delivered,
            vec![
                Effect::ResolveOpenAttention {
                    decision: D::Approve
                },
                Effect::IssueGrant {
                    mode: GrantMode::HumanApproved
                },
            ]
        )
    );

    // Missing evidence blocks; the unchanged input is asserted too.
    let before = task.clone();
    let mut missing = task.clone();
    missing.proofs.pop();
    assert_eq!(
        transition(&missing, Action::ResolveAttention(resolve(D::Approve))),
        rejected(vec![RejectReason::GateReason(gr(
            AttentionReason::MissingEvidence,
            Some(ac(3))
        ))])
    );
    assert_eq!(task, before);

    // Failed evidence blocks.
    let mut failed = task.clone();
    failed.proofs[0] = proof(ac(1), AttestationStatus::Fail, None, true);
    assert_eq!(
        transition(&failed, Action::ResolveAttention(resolve(D::Approve))),
        rejected(vec![RejectReason::GateReason(gr(
            AttentionReason::GateFailed,
            Some(ac(1))
        ))])
    );

    // Stale-only evidence blocks as STALE, not MISSING.
    let mut stale = task.clone();
    stale.proofs[0] = proof(ac(1), AttestationStatus::Pass, None, false);
    stale.proofs[1] = proof(ac(3), AttestationStatus::Borderline, Some(0.87), true);
    assert_eq!(
        transition(&stale, Action::ResolveAttention(resolve(D::Approve))),
        rejected(vec![RejectReason::GateReason(gr(
            AttentionReason::StaleEvidence,
            Some(ac(1))
        ))])
    );

    // Absent artifact hash and ambiguity each block, in that order.
    let mut unbound = task.clone();
    unbound.artifact_bound = false;
    unbound.ambiguity_flag = true;
    assert_eq!(
        transition(&unbound, Action::ResolveAttention(resolve(D::Approve))),
        rejected(vec![
            RejectReason::ArtifactNotBound,
            RejectReason::AmbiguityBlocksNormalApproval
        ])
    );

    // Unconfirmed resolve never mutates.
    let mut unconfirmed = resolve(D::Approve);
    unconfirmed.confirmed = false;
    assert_eq!(
        transition(&task, Action::ResolveAttention(unconfirmed)),
        rejected(vec![RejectReason::ConfirmationRequired])
    );

    // Resolve only from NEEDS_ATTENTION.
    let mut in_progress = task.clone();
    in_progress.state = TaskState::InProgress;
    assert_eq!(
        transition(&in_progress, Action::ResolveAttention(resolve(D::Approve))),
        rejected(vec![RejectReason::InvalidTransition {
            state: TaskState::InProgress,
            action: ActionKind::ResolveAttention,
        }])
    );
}

// REQ-DLV-013 / AC-DLV-013: explicit override seals reasons, invents nothing.
#[test]
fn ac_dlv_013_override_guards() {
    use AttentionDecision as D;
    let mut task = base();
    task.risk = RiskLevel::Medium;
    task.ambiguity_flag = true;
    task.criteria = vec![
        crit(ac(2), CriterionKind::Deterministic),
        CriterionInput {
            ac_key: ac(3),
            rule: CriterionRule::new(
                CriterionKind::Eval,
                Some(Threshold::new(0.90).unwrap()),
                Some(Threshold::new(0.85).unwrap()),
                Map::new(),
            )
            .unwrap(),
        },
    ];
    task.proofs = vec![proof(ac(2), AttestationStatus::Fail, None, true)];
    let sealed = vec![
        gr(AttentionReason::AmbiguityFlagged, None),
        gr(AttentionReason::GateFailed, Some(ac(2))),
        gr(AttentionReason::MissingEvidence, Some(ac(3))),
        gr(AttentionReason::LowRiskRequired, None),
    ];
    let override_approve = |comment: bool| ResolveInput {
        override_flag: Some(true),
        comment_nonblank: comment,
        ..resolve(D::Approve)
    };
    assert_eq!(
        transition(&task, Action::ResolveAttention(override_approve(true))),
        accepted(
            TaskState::Delivered,
            vec![
                Effect::ResolveOpenAttention {
                    decision: D::Approve
                },
                Effect::SealOverrideReasons {
                    reasons: sealed.clone()
                },
                Effect::IssueGrant {
                    mode: GrantMode::HumanOverride
                },
            ]
        )
    );

    // Blank comment, missing artifact and drift forbid override.
    assert_eq!(
        transition(&task, Action::ResolveAttention(override_approve(false))),
        rejected(vec![RejectReason::OverrideCommentRequired])
    );
    let mut unbound = task.clone();
    unbound.artifact_bound = false;
    assert_eq!(
        transition(&unbound, Action::ResolveAttention(override_approve(true))),
        rejected(vec![RejectReason::ArtifactNotBound])
    );
    let mut drifted = task.clone();
    drifted.drift_flag = true;
    assert_eq!(
        transition(&drifted, Action::ResolveAttention(override_approve(true))),
        rejected(vec![RejectReason::SpecDriftBlocks])
    );

    // Override field present (even false) on non-APPROVE is rejected.
    for decision in [D::RequestRevision, D::Reject, D::Cancel, D::RepinSpec] {
        let mut input = resolve(decision);
        input.override_flag = Some(false);
        let got = transition(&task, Action::ResolveAttention(input));
        assert!(
            matches!(got, Decision::Rejected { ref reasons } if reasons.contains(&RejectReason::OverridePresentOnNonApprove)),
            "{decision}: {got:?}"
        );
    }

    // An override with no stop reasons seals nothing and is rejected.
    let clean = base();
    assert_eq!(
        transition(&clean, Action::ResolveAttention(override_approve(true))),
        rejected(vec![RejectReason::OverrideNothingToSeal])
    );
}

// REQ-DLV-006 / AC-DLV-006: drift permits only CANCEL or a confirmed repin
// to the latest approved revision with valid replacement ACs.
#[test]
fn ac_dlv_006_repin_and_drift_guards() {
    use AttentionDecision as D;
    let mut task = base();
    task.drift_flag = true;
    task.ambiguity_flag = true; // preserved across a repin, never cleared here
    let repin = |latest: bool, valid: bool| ResolveInput {
        repin_fields_present: true,
        repin_to_latest_approved: latest,
        repin_ac_keys_valid: valid,
        ..resolve(D::RepinSpec)
    };
    assert_eq!(
        transition(&task, Action::ResolveAttention(repin(true, true))),
        accepted(
            TaskState::Draft,
            vec![
                Effect::ResolveOpenAttention {
                    decision: D::RepinSpec
                },
                Effect::VoidActiveReceipts,
                Effect::ClearClaimAndArtifact,
                Effect::ClearDrift,
            ]
        )
    );
    assert_eq!(
        transition(&task, Action::ResolveAttention(repin(false, true))),
        rejected(vec![RejectReason::RepinRequiresLatestApproved])
    );
    assert_eq!(
        transition(&task, Action::ResolveAttention(repin(true, false))),
        rejected(vec![RejectReason::RepinRequiresValidAcKeys])
    );
    // A repin submitted without its fields fails all three repin guards.
    assert_eq!(
        transition(&task, Action::ResolveAttention(resolve(D::RepinSpec))),
        rejected(vec![
            RejectReason::RepinFieldsRequired,
            RejectReason::RepinRequiresLatestApproved,
            RejectReason::RepinRequiresValidAcKeys
        ])
    );
    // Repin with latest/valid guards satisfied but fields absent rejects.
    let mut no_fields = resolve(D::RepinSpec);
    no_fields.repin_to_latest_approved = true;
    no_fields.repin_ac_keys_valid = true;
    assert_eq!(
        transition(&task, Action::ResolveAttention(no_fields)),
        rejected(vec![RejectReason::RepinFieldsRequired])
    );

    // During drift every other decision except CANCEL is forbidden.
    for decision in [D::Approve, D::RequestRevision, D::Reject] {
        assert_eq!(
            transition(&task, Action::ResolveAttention(resolve(decision))),
            rejected(vec![RejectReason::SpecDriftBlocks]),
            "{decision} under drift"
        );
    }
    assert_eq!(
        transition(&task, Action::ResolveAttention(resolve(D::Cancel))),
        accepted(
            TaskState::Canceled,
            vec![Effect::ResolveOpenAttention {
                decision: D::Cancel
            }]
        )
    );

    // Repin without drift, and repin fields on a normal approve, reject.
    let clean = base();
    assert_eq!(
        transition(&clean, Action::ResolveAttention(repin(true, true))),
        rejected(vec![RejectReason::RepinRequiresDrift])
    );
    let mut approve_with_fields = resolve(D::Approve);
    approve_with_fields.repin_fields_present = true;
    assert_eq!(
        transition(&clean, Action::ResolveAttention(approve_with_fields)),
        rejected(vec![RejectReason::RepinFieldsOnNonRepin])
    );
}

// REQ-DLV-012: revision / reject / cancel decisions and their guards.
#[test]
fn ac_dlv_012_revision_reject_cancel() {
    use AttentionDecision as D;
    let mut task = base();
    task.ambiguity_flag = true;
    assert_eq!(
        transition(&task, Action::ResolveAttention(resolve(D::RequestRevision))),
        accepted(
            TaskState::InProgress,
            vec![
                Effect::ResolveOpenAttention {
                    decision: D::RequestRevision
                },
                Effect::ClearAmbiguity,
            ]
        )
    );
    let mut unclaimed = task.clone();
    unclaimed.claimed = false;
    assert_eq!(
        transition(
            &unclaimed,
            Action::ResolveAttention(resolve(D::RequestRevision))
        ),
        rejected(vec![RejectReason::RequestRevisionRequiresClaim])
    );
    assert_eq!(
        transition(&task, Action::ResolveAttention(resolve(D::Reject))),
        accepted(
            TaskState::Rejected,
            vec![Effect::ResolveOpenAttention {
                decision: D::Reject
            }]
        )
    );
}

// REQ-DLV-009/010: receipts bind to the current artifact, are linked,
// machine-only, consistent, and supersede the previous active receipt.
#[test]
fn ac_dlv_009_010_receipt_binding() {
    let mut task = base();
    task.state = TaskState::Submitted;
    // Superseding the only criterion with a fresh PASS auto-delivers (low).
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: proof(ac(1), AttestationStatus::Pass, None, true),
                bound_to_current: true,
            }
        ),
        accepted(
            TaskState::Delivered,
            vec![
                Effect::SupersedePreviousReceipt { ac_key: ac(1) },
                Effect::IssueGrant {
                    mode: GrantMode::Auto
                },
            ]
        )
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: proof(ac(1), AttestationStatus::Pass, None, true),
                bound_to_current: false,
            }
        ),
        rejected(vec![RejectReason::ReceiptUnbound])
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: proof(ac(9), AttestationStatus::Pass, None, true),
                bound_to_current: true,
            }
        ),
        rejected(vec![RejectReason::ReceiptUnlinked { ac_key: ac(9) }])
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: proof(ac(1), AttestationStatus::Borderline, None, true),
                bound_to_current: true,
            }
        ),
        rejected(vec![RejectReason::ReceiptContradictory { ac_key: ac(1) }])
    );
    // HUMAN criteria never accept receipts; receipts bind only after submit.
    task.criteria = vec![crit(ac(4), CriterionKind::Human)];
    task.proofs = vec![];
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: proof(ac(4), AttestationStatus::Pass, None, true),
                bound_to_current: true,
            }
        ),
        rejected(vec![RejectReason::ReceiptForHuman { ac_key: ac(4) }])
    );
    let mut in_progress = base();
    in_progress.state = TaskState::InProgress;
    assert_eq!(
        transition(
            &in_progress,
            Action::SubmitReceipt {
                proof: proof(ac(1), AttestationStatus::Pass, None, true),
                bound_to_current: true,
            }
        ),
        rejected(vec![RejectReason::InvalidTransition {
            state: TaskState::InProgress,
            action: ActionKind::SubmitReceipt,
        }])
    );
}

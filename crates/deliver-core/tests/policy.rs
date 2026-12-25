use deliver_core::policy::*;
use deliver_core::transition::*;
use deliver_core::types::*;
use serde_json::Map;

fn ac(n: u32) -> AcKey {
    format!("AC-{n:03}").parse().unwrap()
}
fn rule(kind: CriterionKind) -> CriterionRule {
    CriterionRule::new(kind, None, None, Map::new()).unwrap()
}
fn eval_rule(threshold: f64, min: Option<f64>) -> CriterionRule {
    CriterionRule::new(
        CriterionKind::Eval,
        Some(Threshold::new(threshold).unwrap()),
        min.map(|m| Threshold::new(m).unwrap()),
        Map::new(),
    )
    .unwrap()
}
fn crit(key: AcKey, kind: CriterionKind) -> CriterionInput {
    CriterionInput {
        ac_key: key,
        rule: rule(kind),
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
fn pass(key: AcKey) -> ProofInput {
    proof(key, AttestationStatus::Pass, None, true)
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
fn invalid(state: TaskState, action: ActionKind) -> Decision {
    rejected(vec![RejectReason::InvalidTransition { state, action }])
}
fn terminal(state: TaskState) -> Decision {
    rejected(vec![RejectReason::TerminalState(state)])
}

/// Base snapshot: low risk, one SPEC criterion with a fresh PASS, no flags,
/// bound artifact, claimed, dependencies delivered. Only `state` varies.
fn snap(state: TaskState) -> TaskSnapshot {
    TaskSnapshot {
        flow_flags: None,
        state,
        risk: RiskLevel::Low,
        criteria: vec![crit(ac(1), CriterionKind::Spec)],
        proofs: vec![pass(ac(1))],
        ambiguity_flag: false,
        drift_flag: false,
        artifact_bound: true,
        claimed: true,
        dependencies_delivered: true,
    }
}
fn eval_input(task: &TaskSnapshot) -> EvaluationInput {
    EvaluationInput {
        flow_flags: None,
        risk: task.risk,
        ambiguity_flag: task.ambiguity_flag,
        drift_flag: task.drift_flag,
        criteria: task.criteria.clone(),
        proofs: task.proofs.clone(),
    }
}

// REQ-DLV-006/008/009/010/011/012/013 (AC-DLV-011 guard matrix).
#[test]
fn ac_dlv_011_guard_matrix() {
    use ActionKind as K;
    use TaskState as S;

    let ready = Action::Ready;
    let dispatch = Action::Dispatch;
    let claim = Action::Claim;
    let submit = Action::SubmitArtifact {
        hash_changed: false,
        ambiguity: false,
        summary_nonblank: true,
    };
    let flag = Action::FlagAmbiguity;
    let evaluate_action = Action::Evaluate { explicit: true };
    let cancel = Action::Cancel { confirmed: true };
    let submit_receipt = Action::SubmitReceipt {
        proof: pass(ac(1)),
        bound_to_current: true,
    };
    let resolve_approve = Action::ResolveAttention(ResolveInput {
        decision: AttentionDecision::Approve,
        override_flag: None,
        comment_nonblank: false,
        confirmed: true,
        repin_fields_present: false,
        repin_to_latest_approved: false,
        repin_ac_keys_valid: false,
    });
    let ambiguity_effects = vec![
        Effect::SetAmbiguityFlag,
        Effect::OpenOrUpdateAttention {
            reasons: vec![gr(AttentionReason::AmbiguityFlagged, None)],
        },
    ];

    // Hand-written oracle: ten states x actions. Terminal states reject
    // every action; nonterminal invalid cells reject InvalidTransition.
    let mut table: Vec<(TaskState, Action, Decision)> = vec![
        // DRAFT
        (S::Draft, ready.clone(), accepted(S::Ready, vec![])),
        (S::Draft, dispatch.clone(), invalid(S::Draft, K::Dispatch)),
        (S::Draft, claim.clone(), invalid(S::Draft, K::Claim)),
        (
            S::Draft,
            submit.clone(),
            invalid(S::Draft, K::SubmitArtifact),
        ),
        (S::Draft, flag.clone(), invalid(S::Draft, K::FlagAmbiguity)),
        (
            S::Draft,
            evaluate_action.clone(),
            invalid(S::Draft, K::Evaluate),
        ),
        (S::Draft, cancel.clone(), accepted(S::Canceled, vec![])),
        (
            S::Draft,
            submit_receipt.clone(),
            invalid(S::Draft, K::SubmitReceipt),
        ),
        (
            S::Draft,
            resolve_approve.clone(),
            invalid(S::Draft, K::ResolveAttention),
        ),
        // READY
        (S::Ready, ready.clone(), invalid(S::Ready, K::Ready)),
        (S::Ready, dispatch.clone(), accepted(S::Dispatched, vec![])),
        (S::Ready, claim.clone(), invalid(S::Ready, K::Claim)),
        (
            S::Ready,
            submit.clone(),
            invalid(S::Ready, K::SubmitArtifact),
        ),
        (S::Ready, flag.clone(), invalid(S::Ready, K::FlagAmbiguity)),
        (
            S::Ready,
            evaluate_action.clone(),
            invalid(S::Ready, K::Evaluate),
        ),
        (S::Ready, cancel.clone(), accepted(S::Canceled, vec![])),
        (
            S::Ready,
            submit_receipt.clone(),
            invalid(S::Ready, K::SubmitReceipt),
        ),
        (
            S::Ready,
            resolve_approve.clone(),
            invalid(S::Ready, K::ResolveAttention),
        ),
        // DISPATCHED (not yet claimed: no artifact / ambiguity endpoint)
        (
            S::Dispatched,
            ready.clone(),
            invalid(S::Dispatched, K::Ready),
        ),
        (
            S::Dispatched,
            dispatch.clone(),
            invalid(S::Dispatched, K::Dispatch),
        ),
        (
            S::Dispatched,
            claim.clone(),
            accepted(S::InProgress, vec![]),
        ),
        (
            S::Dispatched,
            submit.clone(),
            invalid(S::Dispatched, K::SubmitArtifact),
        ),
        (
            S::Dispatched,
            flag.clone(),
            invalid(S::Dispatched, K::FlagAmbiguity),
        ),
        (
            S::Dispatched,
            evaluate_action.clone(),
            invalid(S::Dispatched, K::Evaluate),
        ),
        (S::Dispatched, cancel.clone(), accepted(S::Canceled, vec![])),
        (
            S::Dispatched,
            submit_receipt.clone(),
            invalid(S::Dispatched, K::SubmitReceipt),
        ),
        (
            S::Dispatched,
            resolve_approve.clone(),
            invalid(S::Dispatched, K::ResolveAttention),
        ),
        // IN_PROGRESS
        (
            S::InProgress,
            ready.clone(),
            invalid(S::InProgress, K::Ready),
        ),
        (
            S::InProgress,
            dispatch.clone(),
            invalid(S::InProgress, K::Dispatch),
        ),
        (
            S::InProgress,
            claim.clone(),
            invalid(S::InProgress, K::Claim),
        ),
        (
            S::InProgress,
            submit.clone(),
            accepted(S::Submitted, vec![]),
        ),
        (
            S::InProgress,
            flag.clone(),
            accepted(S::NeedsAttention, ambiguity_effects.clone()),
        ),
        (
            S::InProgress,
            evaluate_action.clone(),
            invalid(S::InProgress, K::Evaluate),
        ),
        (S::InProgress, cancel.clone(), accepted(S::Canceled, vec![])),
        (
            S::InProgress,
            submit_receipt.clone(),
            invalid(S::InProgress, K::SubmitReceipt),
        ),
        (
            S::InProgress,
            resolve_approve.clone(),
            invalid(S::InProgress, K::ResolveAttention),
        ),
        // SUBMITTED (complete fresh PASS, low risk: explicit evaluate AUTO)
        (S::Submitted, ready.clone(), invalid(S::Submitted, K::Ready)),
        (
            S::Submitted,
            dispatch.clone(),
            invalid(S::Submitted, K::Dispatch),
        ),
        (S::Submitted, claim.clone(), invalid(S::Submitted, K::Claim)),
        (S::Submitted, submit.clone(), accepted(S::Submitted, vec![])),
        (
            S::Submitted,
            flag.clone(),
            accepted(S::NeedsAttention, ambiguity_effects.clone()),
        ),
        (
            S::Submitted,
            evaluate_action.clone(),
            accepted(
                S::Delivered,
                vec![Effect::IssueGrant {
                    mode: GrantMode::Auto,
                }],
            ),
        ),
        (S::Submitted, cancel.clone(), accepted(S::Canceled, vec![])),
        (
            S::Submitted,
            submit_receipt.clone(),
            accepted(
                S::Delivered,
                vec![
                    Effect::SupersedePreviousReceipt { ac_key: ac(1) },
                    Effect::IssueGrant {
                        mode: GrantMode::Auto,
                    },
                ],
            ),
        ),
        (
            S::Submitted,
            resolve_approve.clone(),
            invalid(S::Submitted, K::ResolveAttention),
        ),
        // EVALUATING
        (
            S::Evaluating,
            ready.clone(),
            invalid(S::Evaluating, K::Ready),
        ),
        (
            S::Evaluating,
            dispatch.clone(),
            invalid(S::Evaluating, K::Dispatch),
        ),
        (
            S::Evaluating,
            claim.clone(),
            invalid(S::Evaluating, K::Claim),
        ),
        (
            S::Evaluating,
            submit.clone(),
            accepted(S::Submitted, vec![]),
        ),
        (
            S::Evaluating,
            flag.clone(),
            accepted(S::NeedsAttention, ambiguity_effects.clone()),
        ),
        (
            S::Evaluating,
            evaluate_action.clone(),
            accepted(
                S::Delivered,
                vec![Effect::IssueGrant {
                    mode: GrantMode::Auto,
                }],
            ),
        ),
        (S::Evaluating, cancel.clone(), accepted(S::Canceled, vec![])),
        (
            S::Evaluating,
            submit_receipt.clone(),
            accepted(
                S::Delivered,
                vec![
                    Effect::SupersedePreviousReceipt { ac_key: ac(1) },
                    Effect::IssueGrant {
                        mode: GrantMode::Auto,
                    },
                ],
            ),
        ),
        (
            S::Evaluating,
            resolve_approve.clone(),
            invalid(S::Evaluating, K::ResolveAttention),
        ),
        // NEEDS_ATTENTION: only cancel (or a resolve) leaves; cancel resolves it.
        (
            S::NeedsAttention,
            ready.clone(),
            invalid(S::NeedsAttention, K::Ready),
        ),
        (
            S::NeedsAttention,
            dispatch.clone(),
            invalid(S::NeedsAttention, K::Dispatch),
        ),
        (
            S::NeedsAttention,
            claim.clone(),
            invalid(S::NeedsAttention, K::Claim),
        ),
        (
            S::NeedsAttention,
            submit.clone(),
            invalid(S::NeedsAttention, K::SubmitArtifact),
        ),
        (
            S::NeedsAttention,
            flag.clone(),
            invalid(S::NeedsAttention, K::FlagAmbiguity),
        ),
        (
            S::NeedsAttention,
            evaluate_action.clone(),
            invalid(S::NeedsAttention, K::Evaluate),
        ),
        (
            S::NeedsAttention,
            cancel.clone(),
            accepted(
                S::Canceled,
                vec![Effect::ResolveOpenAttention {
                    decision: AttentionDecision::Cancel,
                }],
            ),
        ),
        (
            S::NeedsAttention,
            submit_receipt.clone(),
            invalid(S::NeedsAttention, K::SubmitReceipt),
        ),
        (
            S::NeedsAttention,
            resolve_approve.clone(),
            accepted(
                S::Delivered,
                vec![
                    Effect::ResolveOpenAttention {
                        decision: AttentionDecision::Approve,
                    },
                    Effect::IssueGrant {
                        mode: GrantMode::HumanApproved,
                    },
                ],
            ),
        ),
    ];
    // Terminal immutability: every action rejected, input unchanged.
    for state in [S::Delivered, S::Rejected, S::Canceled] {
        for action in [
            ready.clone(),
            dispatch.clone(),
            claim.clone(),
            submit.clone(),
            flag.clone(),
            evaluate_action.clone(),
            cancel.clone(),
            submit_receipt.clone(),
            resolve_approve.clone(),
        ] {
            table.push((state, action, terminal(state)));
        }
    }

    for (state, action, expected) in &table {
        let task = snap(*state);
        let before = task.clone();
        let first = transition(&task, action.clone());
        assert_eq!(&first, expected, "{state} + {action:?}");
        assert_eq!(
            first,
            transition(&task, action.clone()),
            "deterministic: {state} + {action:?}"
        );
        if matches!(expected, Decision::Rejected { .. }) {
            assert!(
                matches!(first, Decision::Rejected { .. }),
                "rejected carries no effects: {state} + {action:?}"
            );
        }
        assert_eq!(
            task, before,
            "rejected/accepted transition must not mutate input: {state} + {action:?}"
        );
    }

    // evaluate is deterministic: same input twice gives the same result.
    for explicit in [false, true] {
        let input = eval_input(&snap(S::Submitted));
        assert_eq!(
            evaluate(&input, explicit),
            evaluate(&input, explicit),
            "evaluate deterministic (auto) explicit={explicit}"
        );
        let mut waiting_task = snap(S::Submitted);
        waiting_task
            .criteria
            .push(crit(ac(2), CriterionKind::Deterministic));
        let waiting_input = eval_input(&waiting_task);
        assert_eq!(
            evaluate(&waiting_input, explicit),
            evaluate(&waiting_input, explicit),
            "evaluate deterministic (waiting/attention) explicit={explicit}"
        );
    }

    // Cancellation requires confirmation, from every nonterminal state.
    for state in [
        S::Draft,
        S::Ready,
        S::Dispatched,
        S::InProgress,
        S::Submitted,
        S::Evaluating,
        S::NeedsAttention,
    ] {
        let task = snap(state);
        assert_eq!(
            transition(&task, Action::Cancel { confirmed: false }),
            rejected(vec![RejectReason::ConfirmationRequired]),
            "{state} unconfirmed cancel"
        );
    }

    // Ready/Dispatch/Claim recheck dependencies and drift.
    for (from, action) in [
        (S::Draft, Action::Ready),
        (S::Ready, Action::Dispatch),
        (S::Dispatched, Action::Claim),
    ] {
        let mut task = snap(from);
        task.dependencies_delivered = false;
        assert_eq!(
            transition(&task, action.clone()),
            rejected(vec![RejectReason::DependenciesUnmet]),
            "{from} deps"
        );
        let mut task = snap(from);
        task.drift_flag = true;
        assert_eq!(
            transition(&task, action.clone()),
            rejected(vec![RejectReason::SpecDriftBlocks]),
            "{from} drift"
        );
        let mut task = snap(from);
        task.drift_flag = true;
        task.dependencies_delivered = false;
        assert_eq!(
            transition(&task, action),
            rejected(vec![
                RejectReason::SpecDriftBlocks,
                RejectReason::DependenciesUnmet
            ]),
            "{from} drift+deps order"
        );
    }

    // Artifact binding: changed hash voids; ambiguity needs a summary and
    // opens attention immediately.
    let task = snap(S::InProgress);
    assert_eq!(
        transition(
            &task,
            Action::SubmitArtifact {
                hash_changed: true,
                ambiguity: false,
                summary_nonblank: true
            }
        ),
        accepted(S::Submitted, vec![Effect::VoidActiveReceipts])
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitArtifact {
                hash_changed: false,
                ambiguity: true,
                summary_nonblank: false
            }
        ),
        rejected(vec![RejectReason::SubmitAmbiguityRequiresSummary])
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitArtifact {
                hash_changed: true,
                ambiguity: true,
                summary_nonblank: true
            }
        ),
        accepted(
            S::NeedsAttention,
            vec![
                Effect::VoidActiveReceipts,
                Effect::SetAmbiguityFlag,
                Effect::OpenOrUpdateAttention {
                    reasons: vec![gr(AttentionReason::AmbiguityFlagged, None)]
                },
            ]
        )
    );

    // Partial PASS waits (non-explicit); FAIL/BORDERLINE stops immediately.
    let mut task = snap(S::Submitted);
    task.criteria = vec![
        crit(ac(1), CriterionKind::Spec),
        crit(ac(2), CriterionKind::Deterministic),
        CriterionInput {
            ac_key: ac(3),
            rule: eval_rule(0.90, Some(0.85)),
        },
    ];
    task.proofs = vec![pass(ac(1))];
    assert_eq!(
        evaluate(&eval_input(&task), false),
        Ok(Triage::Waiting {
            awaiting: vec![ac(2), ac(3)]
        })
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: pass(ac(2)),
                bound_to_current: true
            }
        ),
        accepted(S::Evaluating, vec![])
    );
    assert_eq!(
        transition(
            &task,
            Action::SubmitReceipt {
                proof: proof(ac(2), AttestationStatus::Fail, None, true),
                bound_to_current: true,
            }
        ),
        accepted(
            S::NeedsAttention,
            vec![Effect::OpenOrUpdateAttention {
                reasons: vec![
                    gr(AttentionReason::GateFailed, Some(ac(2))),
                    gr(AttentionReason::MissingEvidence, Some(ac(3))),
                ]
            }]
        )
    );

    // Explicit evaluation finalizes missing gates; missing vs stale differ.
    assert_eq!(
        transition(&task, Action::Evaluate { explicit: true }),
        accepted(
            S::NeedsAttention,
            vec![Effect::OpenOrUpdateAttention {
                reasons: vec![
                    gr(AttentionReason::MissingEvidence, Some(ac(2))),
                    gr(AttentionReason::MissingEvidence, Some(ac(3))),
                ]
            }]
        )
    );
    let mut stale = task.clone();
    stale.proofs = vec![proof(ac(1), AttestationStatus::Pass, None, false)];
    assert_eq!(
        evaluate(&eval_input(&stale), false),
        Ok(Triage::Waiting {
            awaiting: vec![ac(1), ac(2), ac(3)]
        })
    );
    assert_eq!(
        evaluate(&eval_input(&stale), true),
        Ok(Triage::NeedsAttention {
            reasons: vec![
                gr(AttentionReason::StaleEvidence, Some(ac(1))),
                gr(AttentionReason::MissingEvidence, Some(ac(2))),
                gr(AttentionReason::MissingEvidence, Some(ac(3))),
            ]
        })
    );

    // Ambiguity and drift stop immediately, even on complete PASS.
    for (mut task, reason) in [
        (snap(S::Submitted), AttentionReason::AmbiguityFlagged),
        (snap(S::Submitted), AttentionReason::SpecDrift),
    ] {
        if reason == AttentionReason::AmbiguityFlagged {
            task.ambiguity_flag = true;
        } else {
            task.drift_flag = true;
        }
        assert_eq!(
            evaluate(&eval_input(&task), false),
            Ok(Triage::NeedsAttention {
                reasons: vec![gr(reason, None)]
            })
        );
    }

    // All risks: only low may AUTO; medium/high stop even on complete PASS.
    for (risk, expected) in [
        (RiskLevel::Low, Ok(Triage::Auto)),
        (
            RiskLevel::Medium,
            Ok(Triage::NeedsAttention {
                reasons: vec![gr(AttentionReason::LowRiskRequired, None)],
            }),
        ),
        (
            RiskLevel::High,
            Ok(Triage::NeedsAttention {
                reasons: vec![gr(AttentionReason::LowRiskRequired, None)],
            }),
        ),
    ] {
        let mut task = snap(S::Submitted);
        task.risk = risk;
        assert_eq!(evaluate(&eval_input(&task), true), expected, "{risk}");
    }

    // HUMAN criterion blocks AUTO; HUMAN-only waits until explicit.
    let mut task = snap(S::Submitted);
    task.criteria = vec![
        crit(ac(1), CriterionKind::Spec),
        crit(ac(4), CriterionKind::Human),
    ];
    task.proofs = vec![pass(ac(1))];
    assert_eq!(
        evaluate(&eval_input(&task), false),
        Ok(Triage::NeedsAttention {
            reasons: vec![gr(AttentionReason::HumanCriterion, None)]
        })
    );
    let mut human_only = snap(S::Submitted);
    human_only.criteria = vec![crit(ac(4), CriterionKind::Human)];
    human_only.proofs = vec![];
    assert_eq!(
        evaluate(&eval_input(&human_only), false),
        Ok(Triage::Waiting {
            awaiting: vec![ac(4)]
        })
    );
    assert_eq!(
        evaluate(&eval_input(&human_only), true),
        Ok(Triage::NeedsAttention {
            reasons: vec![gr(AttentionReason::HumanCriterion, None)]
        })
    );

    // Every applicable reason, in gate order, without short-circuiting.
    let mut task = snap(S::Submitted);
    task.risk = RiskLevel::High;
    task.ambiguity_flag = true;
    task.drift_flag = true;
    task.criteria = vec![
        CriterionInput {
            ac_key: ac(3),
            rule: eval_rule(0.90, Some(0.85)),
        },
        crit(ac(1), CriterionKind::Spec),
        crit(ac(2), CriterionKind::Deterministic),
        crit(ac(4), CriterionKind::Human),
    ];
    task.proofs = vec![
        proof(ac(2), AttestationStatus::Fail, None, true),
        proof(ac(3), AttestationStatus::Borderline, Some(0.87), true),
    ];
    assert_eq!(
        evaluate(&eval_input(&task), true),
        Ok(Triage::NeedsAttention {
            reasons: vec![
                gr(AttentionReason::SpecDrift, None),
                gr(AttentionReason::AmbiguityFlagged, None),
                gr(AttentionReason::MissingEvidence, Some(ac(1))),
                gr(AttentionReason::GateFailed, Some(ac(2))),
                gr(AttentionReason::EvalBorderline, Some(ac(3))),
                gr(AttentionReason::HumanCriterion, None),
                gr(AttentionReason::LowRiskRequired, None),
            ]
        })
    );

    // Overrides (full resolve matrix in tests/transition.rs): a confirmed
    // override with a comment seals every stop reason; drift forbids it.
    let mut task = snap(S::NeedsAttention);
    task.risk = RiskLevel::Medium;
    task.ambiguity_flag = true;
    task.criteria = vec![crit(ac(2), CriterionKind::Deterministic)];
    task.proofs = vec![proof(ac(2), AttestationStatus::Fail, None, true)];
    let sealed = vec![
        gr(AttentionReason::AmbiguityFlagged, None),
        gr(AttentionReason::GateFailed, Some(ac(2))),
        gr(AttentionReason::LowRiskRequired, None),
    ];
    assert_eq!(
        transition(
            &task,
            Action::ResolveAttention(ResolveInput {
                decision: AttentionDecision::Approve,
                override_flag: Some(true),
                comment_nonblank: true,
                confirmed: true,
                repin_fields_present: false,
                repin_to_latest_approved: false,
                repin_ac_keys_valid: false,
            })
        ),
        accepted(
            S::Delivered,
            vec![
                Effect::ResolveOpenAttention {
                    decision: AttentionDecision::Approve
                },
                Effect::SealOverrideReasons { reasons: sealed },
                Effect::IssueGrant {
                    mode: GrantMode::HumanOverride
                },
            ]
        )
    );
    let mut drifted = task.clone();
    drifted.drift_flag = true;
    assert_eq!(
        transition(
            &drifted,
            Action::ResolveAttention(ResolveInput {
                decision: AttentionDecision::Approve,
                override_flag: Some(true),
                comment_nonblank: true,
                confirmed: true,
                repin_fields_present: false,
                repin_to_latest_approved: false,
                repin_ac_keys_valid: false,
            })
        ),
        rejected(vec![RejectReason::SpecDriftBlocks])
    );
}

/// Strict PASS above threshold; inclusive configured band; FAIL otherwise.
#[test]
fn eval_score_boundaries() {
    let band = |threshold: f64, min: Option<f64>| {
        Band::new(
            Threshold::new(threshold).unwrap(),
            min.map(|m| Threshold::new(m).unwrap()),
        )
        .unwrap()
    };
    let cases = [
        // above threshold passes (strictly)
        (band(0.90, Some(0.85)), 0.91, Some(AttestationStatus::Pass)),
        (band(0.90, Some(0.85)), 1.0, Some(AttestationStatus::Pass)),
        (band(0.90, None), 0.91, Some(AttestationStatus::Pass)),
        (band(0.0, None), 0.01, Some(AttestationStatus::Pass)),
        // at threshold: borderline only with a configured inclusive band
        (
            band(0.90, Some(0.85)),
            0.90,
            Some(AttestationStatus::Borderline),
        ),
        (band(0.90, None), 0.90, Some(AttestationStatus::Fail)),
        (
            band(1.0, Some(1.0)),
            1.0,
            Some(AttestationStatus::Borderline),
        ),
        (band(1.0, None), 1.0, Some(AttestationStatus::Fail)),
        (
            band(0.0, Some(0.0)),
            0.0,
            Some(AttestationStatus::Borderline),
        ),
        (band(0.0, None), 0.0, Some(AttestationStatus::Fail)),
        // inclusive lower bound; below it fails
        (
            band(0.90, Some(0.85)),
            0.85,
            Some(AttestationStatus::Borderline),
        ),
        (band(0.90, Some(0.85)), 0.849, Some(AttestationStatus::Fail)),
        (band(0.90, Some(0.85)), 0.0, Some(AttestationStatus::Fail)),
        // adjacent floats around the threshold
        (
            band(0.90, None),
            0.9000000000000001,
            Some(AttestationStatus::Pass),
        ),
        // non-finite / out-of-range scores are rejected, never classified
        (band(0.90, None), f64::NAN, None),
        (band(0.90, None), f64::INFINITY, None),
        (band(0.90, None), f64::NEG_INFINITY, None),
        (band(0.90, None), -0.1, None),
        (band(0.90, None), 1.1, None),
    ];
    for (band, score, expected) in cases {
        assert_eq!(classify_eval(band, score), expected, "score {score}");
    }
}

/// Contradictory scores/statuses are rejected before any triage.
#[test]
fn contradictory_receipts_rejected() {
    use AttestationStatus as St;
    let eval = CriterionInput {
        ac_key: ac(3),
        rule: eval_rule(0.90, Some(0.85)),
    };
    let spec = crit(ac(1), CriterionKind::Spec);
    let det = crit(ac(2), CriterionKind::Deterministic);
    let human = crit(ac(4), CriterionKind::Human);
    let contra = |c: &CriterionInput| PolicyError::ContradictoryReceipt {
        ac_key: c.ac_key.clone(),
    };
    let invalid = |c: &CriterionInput| PolicyError::InvalidScore {
        ac_key: c.ac_key.clone(),
    };

    // Consistent receipts validate.
    assert_eq!(
        validate_receipt(&eval, &proof(ac(3), St::Pass, Some(0.94), true)),
        Ok(St::Pass)
    );
    assert_eq!(
        validate_receipt(&eval, &proof(ac(3), St::Borderline, Some(0.87), true)),
        Ok(St::Borderline)
    );
    assert_eq!(
        validate_receipt(&eval, &proof(ac(3), St::Fail, Some(0.50), true)),
        Ok(St::Fail)
    );
    assert_eq!(validate_receipt(&spec, &pass(ac(1))), Ok(St::Pass));

    // EVAL status must equal the classification of its score.
    for (status, score) in [
        (St::Pass, 0.50),
        (St::Pass, 0.90),
        (St::Borderline, 0.95),
        (St::Borderline, 0.50),
        (St::Fail, 0.95),
        (St::Fail, 0.87),
    ] {
        assert_eq!(
            validate_receipt(&eval, &proof(ac(3), status, Some(score), true)),
            Err(contra(&eval)),
            "{status} {score}"
        );
    }
    // EVAL requires a finite in-range score; SPEC/DET forbid scores and
    // BORDERLINE; HUMAN never accepts a receipt.
    assert_eq!(
        validate_receipt(&eval, &proof(ac(3), St::Pass, None, true)),
        Err(invalid(&eval))
    );
    assert_eq!(
        validate_receipt(&eval, &proof(ac(3), St::Pass, Some(f64::NAN), true)),
        Err(invalid(&eval))
    );
    assert_eq!(
        validate_receipt(&eval, &proof(ac(3), St::Pass, Some(1.5), true)),
        Err(invalid(&eval))
    );
    assert_eq!(
        validate_receipt(&spec, &proof(ac(1), St::Pass, Some(0.9), true)),
        Err(contra(&spec))
    );
    assert_eq!(
        validate_receipt(&det, &proof(ac(2), St::Borderline, None, true)),
        Err(contra(&det))
    );
    assert_eq!(
        validate_receipt(&human, &pass(ac(4))),
        Err(PolicyError::ReceiptForHuman { ac_key: ac(4) })
    );

    // The same contradictions are errors at evaluation time, as are
    // duplicate fresh proofs, unlinked proofs and empty criteria.
    let mut task = snap(TaskState::Submitted);
    task.criteria = vec![eval.clone()];
    task.proofs = vec![proof(ac(3), St::Pass, Some(0.50), true)];
    assert_eq!(evaluate(&eval_input(&task), true), Err(contra(&eval)));

    task.proofs = vec![pass(ac(3)), proof(ac(3), St::Pass, Some(0.99), true)];
    assert_eq!(
        evaluate(&eval_input(&task), true),
        Err(PolicyError::DuplicateFreshProof { ac_key: ac(3) })
    );

    task.proofs = vec![pass(ac(9))];
    assert_eq!(
        evaluate(&eval_input(&task), true),
        Err(PolicyError::UnlinkedProof { ac_key: ac(9) })
    );

    task.criteria = vec![];
    task.proofs = vec![];
    assert_eq!(
        evaluate(&eval_input(&task), true),
        Err(PolicyError::EmptyCriteria)
    );

    // A proof linked to a HUMAN criterion is rejected, never ignored,
    // deterministically on every evaluation.
    let mut task = snap(TaskState::Submitted);
    task.criteria = vec![spec.clone(), human.clone()];
    task.proofs = vec![pass(ac(1)), pass(ac(4))];
    for _ in 0..2 {
        assert_eq!(
            evaluate(&eval_input(&task), true),
            Err(PolicyError::ReceiptForHuman { ac_key: ac(4) })
        );
    }
}

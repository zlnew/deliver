use novalit_core::{
    policy::*,
    types::{CriterionKind::*, TaskState::*},
};
#[test]
fn only_complete_proof_can_finish_work() {
    let mut task = Work {
        state: Open,
        bound: true,
        drift: false,
        question_open: false,
        needs_new_work: false,
        checks: vec![(Proof, None), (Human, None)],
    };
    assert_eq!(task.outcome(), Open);
    assert!(task.can_accept());
    task.checks[0].1 = Some(false);
    assert_eq!(task.outcome(), Open);
    task.checks[0].1 = Some(true);
    assert_eq!(task.outcome(), NeedsAttention);
    assert!(!task.can_accept());
    task.checks.pop();
    assert_eq!(task.outcome(), Delivered);
    task.question_open = true;
    assert_eq!(task.outcome(), Open);
    assert!(!task.can_accept());
    assert!(task.can_submit() && task.can_attest());
    task.state = NeedsAttention;
    assert_eq!(
        task.resolve(novalit_core::types::AttentionDecision::Approve),
        None
    );
    task.question_open = false;
    task.state = Open;
    task.drift = true;
    assert_eq!(task.outcome(), NeedsAttention);
    assert!(!task.can_accept());
}

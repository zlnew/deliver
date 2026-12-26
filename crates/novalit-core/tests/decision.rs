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
    task.drift = true;
    assert_eq!(task.outcome(), NeedsAttention);
    assert!(!task.can_accept());
}

//! Only results for the current version belong in this snapshot.
use crate::types::{AttentionDecision, CriterionKind, TaskState};
use TaskState::*;

pub struct Work {
    pub state: TaskState,
    pub bound: bool,
    pub drift: bool,
    pub question_open: bool,
    pub needs_new_work: bool,
    pub checks: Vec<(CriterionKind, Option<bool>)>,
}
impl Work {
    pub fn active(&self) -> bool {
        matches!(self.state, Open | NeedsAttention)
    }
    pub fn can_submit(&self) -> bool {
        self.state == Open && !self.drift
    }
    pub fn can_attest(&self) -> bool {
        self.can_submit() && self.bound && !self.needs_new_work
    }
    pub fn outcome(&self) -> TaskState {
        if self.drift {
            return NeedsAttention;
        }
        if self.question_open
            || !self.bound
            || self.needs_new_work
            || self.checks.is_empty()
            || self
                .checks
                .iter()
                .any(|&(k, r)| k == CriterionKind::Proof && r != Some(true))
        {
            return Open;
        }
        if self.checks.iter().any(|&(k, _)| k == CriterionKind::Human) {
            NeedsAttention
        } else {
            Delivered
        }
    }
    pub fn can_accept(&self) -> bool {
        self.active()
            && !self.question_open
            && self.bound
            && !self.needs_new_work
            && !self.drift
            && !self.checks.is_empty()
            && self.outcome() == Open
    }
    pub fn resolve(&self, decision: AttentionDecision) -> Option<TaskState> {
        if self.state != NeedsAttention {
            return None;
        }
        use AttentionDecision::*;
        match decision {
            Cancel => Some(Canceled),
            Reject if !self.drift => Some(Rejected),
            RequestRevision if !self.drift => Some(Open),
            Approve if !self.drift && self.outcome() != Open => Some(Delivered),
            _ => None,
        }
    }
}

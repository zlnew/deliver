//! Proof is computed from matching work at read time.
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Proof {
    Proven,
    Failed,
    NoProof,
}

#[derive(Clone, Copy)]
pub enum Evidence {
    Open { failed: bool },
    Delivered { record: i64, passed: bool },
}

pub fn check(draft: bool, work: impl IntoIterator<Item = Evidence>) -> Proof {
    if draft {
        return Proof::NoProof;
    }
    let mut open = false;
    let mut latest = None;
    for item in work {
        match item {
            Evidence::Open { failed: true } => return Proof::Failed,
            Evidence::Open { failed: false } => open = true,
            Evidence::Delivered { record, passed } => {
                if latest.is_none_or(|(n, _)| record > n) {
                    latest = Some((record, passed));
                }
            }
        }
    }
    if !open && matches!(latest, Some((_, true))) {
        Proof::Proven
    } else {
        Proof::NoProof
    }
}

pub fn requirement(checks: &[Proof]) -> Proof {
    if checks.contains(&Proof::Failed) {
        Proof::Failed
    } else if !checks.is_empty() && checks.iter().all(|c| *c == Proof::Proven) {
        Proof::Proven
    } else {
        Proof::NoProof
    }
}

#[cfg(test)]
mod tests {
    use super::{Evidence::*, Proof::*, check, requirement};

    #[test]
    fn proof_cases() {
        let yes = Delivered {
            record: 1,
            passed: true,
        };
        let accepted = Delivered {
            record: 2,
            passed: false,
        };
        let later = Delivered {
            record: 3,
            passed: true,
        };
        let open = Open { failed: false };
        let failed = Open { failed: true };
        for (draft, work, want) in [
            (false, vec![], NoProof),
            (true, vec![yes], NoProof),
            (true, vec![failed], NoProof),
            (false, vec![yes], Proven),
            (false, vec![open, yes], NoProof),
            (false, vec![failed, open, yes], Failed),
            (false, vec![accepted, yes], NoProof),
            (false, vec![later, accepted], Proven),
        ] {
            assert_eq!(check(draft, work), want);
        }
        for (checks, want) in [
            (vec![], NoProof),
            (vec![Proven, Proven], Proven),
            (vec![NoProof, Proven], NoProof),
            (vec![NoProof, Failed], Failed),
        ] {
            assert_eq!(requirement(&checks), want);
        }
    }
}

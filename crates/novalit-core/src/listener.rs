//! The session protocol carries event selection and acknowledgements only.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Start {
        events: Vec<String>,
        limit: u32,
    },
    Poll {
        lease: String,
    },
    Renew {
        lease: String,
    },
    Trying {
        lease: String,
    },
    Finish {
        lease: String,
        event_id: String,
        reason: Option<Failure>,
    },
    Release {
        lease: String,
    },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    Exit(i32),
    Timeout,
    Start,
    Interrupted,
    Input,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Exit(code) => write!(f, "exit code {code}"),
            Self::Timeout => f.write_str("timed out"),
            Self::Start => f.write_str("could not start"),
            Self::Interrupted => f.write_str("interrupted"),
            Self::Input => f.write_str("could not send event"),
        }
    }
}

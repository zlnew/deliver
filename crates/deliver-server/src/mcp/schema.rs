//! Tool-specific fields after extracting the common project and write labels.
//! Closed even below the top level; rule_json alone has arbitrary members.
use deliver_core::canonical::Sha256Hex;
use deliver_core::types::{
    AcKey, AtnKey, AttentionDecision, AttentionStatus, AttestationStatus, CriterionKind, RefKey,
    ReqKey, RiskLevel, SpecKey, TaskKey, TaskState, Threshold,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Criterion {
    ac_key: Option<AcKey>,
    kind: CriterionKind,
    description: String,
    threshold: Option<Threshold>,
    borderline_min: Option<Threshold>,
    rule_json: Option<Map<String, Value>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Task {
    title: String,
    risk: RiskLevel,
    ac_keys: Vec<AcKey>,
    target_uri: Option<String>,
    depends_on: Option<Vec<TaskKey>>,
    description: Option<String>,
}

// One ordered inventory for lookup and decoding. Externally tagging the
// arguments keeps caller fields separate from the tool discriminator.
macro_rules! inputs {
    ($($name:literal => $variant:ident { $($fields:tt)* }),+ $(,)?) => {
        pub const TOOLS:&[&str]=&[$($name),+];
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        pub(super) enum Input {
            $(#[serde(rename=$name)] $variant { $($fields)* }),+
        }
    };
}

inputs! {
    "project_list" => ProjectList { limit: Option<u16>, cursor: Option<String> },
    "ref_upsert" => RefUpsert {
        title: String,
        version: String,
        sha256: Sha256Hex,
        uri: Option<String>,
        text_excerpt: Option<String>,
    },
    "spec_draft" => SpecDraft {
        title: Option<String>,
        spec_key: Option<SpecKey>,
        content: String,
    },
    "req_upsert" => ReqUpsert {
        spec_key: SpecKey,
        rev: u64,
        title: String,
        body: String,
        req_key: Option<ReqKey>,
        ref_keys: Option<Vec<RefKey>>,
    },
    "req_remove" => ReqRemove { spec_key: SpecKey, rev: u64, req_key: ReqKey, confirm: bool },
    "criteria_set" => CriteriaSet { req_key: ReqKey, mode: String, criteria: Vec<Criterion> },
    "spec_approve" => SpecApprove {
        spec_key: SpecKey,
        rev: u64,
        confirm: bool,
        note: Option<String>,
    },
    "spec_get" => SpecGet { spec_key: SpecKey, rev: Option<u64> },
    "task_plan" => TaskPlan { spec_key: SpecKey, rev: i64, tasks: Vec<Task> },
    "task_list" => TaskList {
        state: Option<TaskState>,
        risk: Option<RiskLevel>,
        spec_key: Option<SpecKey>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    "task_get" => TaskGet { task_key: TaskKey },
    "task_dispatch" => TaskDispatch { task_keys: Vec<TaskKey> },
    "task_claim" => TaskClaim { task_key: TaskKey, agent_name: Option<String> },
    "task_submit_artifact" => TaskSubmitArtifact {
        task_key: TaskKey,
        artifact_uri: String,
        artifact_hash: Sha256Hex,
        ambiguity: Option<bool>,
        summary: Option<String>,
    },
    "task_flag_ambiguity" => TaskFlagAmbiguity { task_key: TaskKey, reason: String },
    "attest_submit" => AttestSubmit {
        task_key: TaskKey,
        ac_key: AcKey,
        artifact_hash: Sha256Hex,
        status: AttestationStatus,
        score: Option<Threshold>,
        summary: Option<String>,
        evidence_uri: Option<String>,
        attestor: Option<String>,
    },
    "task_evaluate" => TaskEvaluate { task_key: TaskKey },
    "attention_list" => AttentionList {
        status: Option<AttentionStatus>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    "attention_resolve" => AttentionResolve {
        attention_key: AtnKey,
        decision: AttentionDecision,
        confirm: bool,
        #[serde(rename="override")] override_flag: Option<bool>,
        comment: Option<String>,
        to_rev: Option<i64>,
        ac_keys: Option<Vec<AcKey>>,
    },
}

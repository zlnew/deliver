//! Tool-specific fields after extracting the common project and write labels.
//! Unknown fields are rejected at every level.
use novalit_core::canonical::Sha256Hex;
use novalit_core::types::{
    AcKey, AtnKey, AttentionDecision, AttentionStatus, AttestationStatus, CriterionKind, ReqKey,
    SpecKey, TaskKey, TaskState,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Criterion {
    ac_key: Option<AcKey>,
    kind: CriterionKind,
    description: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Task {
    title: String,
    ac_keys: Vec<AcKey>,
    target_uri: Option<String>,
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
    },
    "req_remove" => ReqRemove { spec_key: SpecKey, rev: u64, req_key: ReqKey, confirm: bool },
    "criteria_set" => CriteriaSet { req_key: ReqKey, mode: String, criteria: Vec<Criterion> },
    "spec_propose" => SpecPropose { spec_key: SpecKey, rev: u64 },
    "spec_decide" => SpecDecide { spec_key: SpecKey, rev: u64, decision: String, comment: String, confirm: bool },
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
        spec_key: Option<SpecKey>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    "task_ask" => TaskAsk { task_key: TaskKey, question: String },
    "task_answer" => TaskAnswer { task_key: TaskKey, answer: String, confirm: bool },
    "task_accept" => TaskAccept { task_key: TaskKey, comment: String, confirm: bool },
    "task_get" => TaskGet { task_key: TaskKey },
    "task_submit_artifact" => TaskSubmitArtifact {
        task_key: TaskKey,
        artifact_uri: String,
        artifact_text: Option<String>,
        artifact_hash: Sha256Hex,
        summary: Option<String>,
    },
    "attest_submit" => AttestSubmit {
        task_key: TaskKey,
        ac_key: AcKey,
        artifact_hash: Sha256Hex,
        status: AttestationStatus,
        summary: Option<String>,
        evidence_uri: Option<String>,
        light: Option<String>,
        attestor: Option<String>,
    },
    "light_get" => LightGet { att_key: novalit_core::types::AttKey },
    "attention_list" => AttentionList {
        status: Option<AttentionStatus>,
        limit: Option<u16>,
        cursor: Option<String>,
    },
    "attention_resolve" => AttentionResolve {
        attention_key: AtnKey,
        decision: AttentionDecision,
        confirm: bool,
        comment: Option<String>,
        to_rev: Option<i64>,
        ac_keys: Option<Vec<AcKey>>,
    },
}

use serde_json::json;

fn object(required: &str, optional: &str) -> Value {
    let properties: Map<_, _> = required
        .split_whitespace()
        .chain(optional.split_whitespace())
        .map(|key| (key.to_owned(), field(key)))
        .collect();
    json!({"type":"object","additionalProperties":false,"properties":properties,
        "required":required.split_whitespace().collect::<Vec<_>>()})
}

fn array(items: Value) -> Value {
    json!({"type":"array","minItems":1,"uniqueItems":true,"items":items})
}

fn field(key: &str) -> Value {
    match key {
        "project" => json!({"type":"string","pattern":"^[a-z][a-z0-9-]{0,62}$"}),
        "idempotency_key" => json!({"type":"string","pattern":"^[A-Za-z0-9._:-]{1,128}$"}),
        "light" | "artifact_text" => json!({"type":"string","maxLength":262144}),
        "sha256" | "artifact_hash" => json!({"type":"string","pattern":"^[0-9a-f]{64}$"}),
        "ac_keys" => array(field("ac_key")),
        key if key.ends_with("_key") => {
            let prefix = if key == "attention_key" {
                "ATN".to_owned()
            } else {
                key.trim_end_matches("_key").to_uppercase()
            };
            json!({"type":"string","pattern":format!("^{prefix}-[0-9]{{3,}}$")})
        }
        "criteria" => array(object("kind description", "ac_key")),
        "tasks" => array(object("title ac_keys", "target_uri description")),
        "limit" => json!({"type":"integer","minimum":1,"maximum":200}),
        "rev" | "to_rev" => json!({"type":"integer","minimum":1}),
        "confirm" => json!({"type":"boolean","const":true}),
        "kind" => json!({"type":"string","enum":["PROOF","HUMAN"]}),
        "mode" => json!({"type":"string","enum":["append","replace"]}),
        "state" => {
            json!({"type":"string","enum":["OPEN","NEEDS_ATTENTION","DELIVERED","REJECTED","CANCELED"]})
        }
        "status" => json!({"type":"string","enum":["PASS","FAIL"]}),
        "decision" => {
            json!({"type":"string","enum":["APPROVE","REQUEST_REVISION","REJECT","REPIN_SPEC","CANCEL"]})
        }
        "question" | "answer" => json!({"type":"string","minLength":1,"maxLength":2000}),
        "comment" | "summary" => json!({"type":"string","maxLength":2000}),
        "evidence_uri" => json!({"type":"string","maxLength":1024}),
        "attestor" => json!({"type":"string","maxLength":128}),
        "actor" => json!({"type":"string","minLength":1}),
        _ => json!({"type":"string"}),
    }
}

pub(super) fn discovery() -> Vec<rmcp::model::Tool> {
    let definitions = [
        (
            "project_list",
            "List active projects within the configured scope.",
            "",
            "limit cursor",
            false,
        ),
        (
            "spec_draft",
            "Start a spec by title or copy the newest revision by spec_key, replacing any waiting draft.",
            "project content",
            "title spec_key",
            true,
        ),
        (
            "req_upsert",
            "Add or update a draft requirement.",
            "project spec_key rev title body",
            "req_key",
            true,
        ),
        (
            "req_remove",
            "Delete a draft requirement and its criteria only with explicit human consent for this target and revision.",
            "project spec_key rev req_key confirm",
            "",
            true,
        ),
        (
            "criteria_set",
            "Append or replace typed criteria on a draft requirement.",
            "project req_key mode criteria",
            "",
            true,
        ),
        (
            "spec_propose",
            "Ask for a decision on a draft revision.",
            "project spec_key rev",
            "",
            true,
        ),
        (
            "spec_decide",
            "Request changes or reject a proposal only with explicit human consent.",
            "project spec_key rev decision comment confirm",
            "",
            true,
        ),
        (
            "spec_approve",
            "Approve this draft revision and detect drift only after explicit human consent for this revision.",
            "project spec_key rev confirm",
            "note",
            true,
        ),
        (
            "spec_get",
            "Read requirement and check proof (PROVEN, FAILED or NO_PROOF) and proven counts. Drafts include the approved revision summary.",
            "project spec_key",
            "rev",
            false,
        ),
        (
            "task_plan",
            "Create open tasks pinned to an approved spec revision.",
            "project spec_key rev tasks",
            "",
            true,
        ),
        (
            "task_list",
            "List tasks by state or spec with current checks, result senders and by_worker.",
            "project",
            "state spec_key limit cursor",
            false,
        ),
        (
            "task_ask",
            "Ask one question. The task cannot finish until it is answered.",
            "project task_key question",
            "",
            true,
        ),
        (
            "task_answer",
            "Answer the open question only with explicit human consent.",
            "project task_key answer confirm",
            "",
            true,
        ),
        (
            "task_accept",
            "Accept work with missing or failed proof only with explicit human consent.",
            "project task_key comment confirm",
            "",
            true,
        ),
        (
            "task_get",
            "Read current checks, result senders, by_worker, questions, attention and grant.",
            "project task_key",
            "",
            false,
        ),
        (
            "task_submit_artifact",
            "Bind an artifact. Each submission voids earlier attestations. The text is stored with the task and shown to reviewers. Once the task is finished it cannot be deleted. Never include secrets.",
            "project task_key artifact_uri artifact_hash",
            "summary artifact_text",
            true,
        ),
        (
            "attest_submit",
            "Submit a check result for the bound hash. PASS needs light as text. Send pictures through the terminal or REST. Check for secrets first. Light cannot be removed.",
            "project task_key ac_key artifact_hash status",
            "summary evidence_uri attestor light",
            true,
        ),
        (
            "light_get",
            "Read the text of a result or the type and size of a picture.",
            "project att_key",
            "",
            false,
        ),
        (
            "attention_list",
            "List attention items. The first open or unfiltered page also includes proposed plans and open questions.",
            "project",
            "status limit cursor",
            false,
        ),
        (
            "attention_resolve",
            "Resolve an open item only with explicit human consent for this decision.",
            "project attention_key decision confirm",
            "comment to_rev ac_keys",
            true,
        ),
    ];
    definitions.into_iter().map(|(name,description,required,optional,write)|{
        let optional=if write{format!("{optional} actor idempotency_key")}else{optional.into()};
        let mut schema=object(required,&optional);
        match name{
            "spec_decide"=>schema["properties"]["decision"]=json!({"type":"string","enum":["REQUEST_REVISION","REJECT"]}),
            "spec_draft"=>schema["oneOf"]=json!([{"required":["title"]},{"required":["spec_key"]}]),
            "attention_list"=>schema["properties"]["status"]=json!({"type":"string","enum":["OPEN","RESOLVED"]}),
            "attention_resolve"=>schema["allOf"]=json!([
                {"if":{"properties":{"decision":{"const":"REPIN_SPEC"}}},"then":{"required":["to_rev","ac_keys"]},"else":{"not":{"anyOf":[{"required":["to_rev"]},{"required":["ac_keys"]}]}}}
            ]),
            _=>{}
        }
        rmcp::model::Tool::new(name,description,schema.as_object().cloned().unwrap_or_default())
    }).collect()
}

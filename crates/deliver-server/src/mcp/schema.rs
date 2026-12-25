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
    "flow_get" => FlowGet { version: Option<u64> },
    "flow_set" => FlowSet { flow: Map<String, Value> },
    "step_next" => StepNext { can: Option<Vec<String>> },
    "step_beat" => StepBeat { task_key: TaskKey, take: String, says: Option<String> },
    "step_done" => StepDone {
        task_key: TaskKey,
        take: String,
        answer: String,
        flags: Option<Value>,
        note: Option<String>,
        artifact_uri: Option<String>,
        artifact_hash: Option<Sha256Hex>,
        artifact_text: Option<String>,
    },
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
        artifact_text: Option<String>,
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
        "can" => json!({"type":"array","maxItems":40,"items":field("answer")}),
        "answer" => json!({"type":"string","pattern":"^[a-z][a-z0-9-]{0,39}$"}),
        "take" => json!({"type":"string","pattern":"^[0-9a-f]{32}$"}),
        "says" => json!({"type":"string","maxLength":200}),
        "artifact_text" => json!({"type":"string","maxLength":262144}),
        "sha256" | "artifact_hash" => json!({"type":"string","pattern":"^[0-9a-f]{64}$"}),
        "ref_keys" => array(field("ref_key")),
        "task_keys" | "depends_on" => array(field("task_key")),
        "ac_keys" => array(field("ac_key")),
        key if key.ends_with("_key") => {
            let prefix = if key == "attention_key" {
                "ATN".to_owned()
            } else {
                key.trim_end_matches("_key").to_uppercase()
            };
            json!({"type":"string","pattern":format!("^{prefix}-[0-9]{{3,}}$")})
        }
        "criteria" => array(object(
            "kind description",
            "ac_key threshold borderline_min rule_json",
        )),
        "tasks" => array(object(
            "title risk ac_keys",
            "target_uri depends_on description",
        )),
        "limit" => json!({"type":"integer","minimum":1,"maximum":200}),
        "rev" | "to_rev" => json!({"type":"integer","minimum":1}),
        "score" | "threshold" | "borderline_min" => {
            json!({"type":"number","minimum":0,"maximum":1})
        }
        "ambiguity" | "override" => json!({"type":"boolean"}),
        "flags" => json!({
            "type":"array","maxItems":40,"uniqueItems":true,
            "items":{"type":"object","additionalProperties":false,"required":["name","because"],
                "properties":{
                    "name":{"type":"string","minLength":1,"maxLength":40,"pattern":"^[a-z][a-z0-9-]*$"},
                    "because":{"type":"array","minItems":1,"maxItems":20,"items":{"type":"string","minLength":1,"maxLength":300,"pattern":r"\S"}}
                }}
        }),
        "rule_json" | "flow" => json!({"type":"object"}),
        "confirm" => json!({"type":"boolean","const":true}),
        "kind" => json!({"type":"string","enum":["SPEC","DETERMINISTIC","EVAL","HUMAN"]}),
        "mode" => json!({"type":"string","enum":["append","replace"]}),
        "risk" => json!({"type":"string","enum":["low","medium","high"]}),
        "state" => {
            json!({"type":"string","enum":["DRAFT","READY","DISPATCHED","IN_PROGRESS","SUBMITTED","EVALUATING","NEEDS_ATTENTION","DELIVERED","REJECTED","CANCELED"]})
        }
        "status" => json!({"type":"string","enum":["PASS","FAIL","BORDERLINE"]}),
        "decision" => {
            json!({"type":"string","enum":["APPROVE","REQUEST_REVISION","REJECT","REPIN_SPEC","CANCEL"]})
        }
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
            "flow_get",
            "Read the steps of a project, the newest version unless one is given.",
            "project",
            "version",
            false,
        ),
        (
            "flow_set",
            "Save a new version of the steps of a project. Only when the owner asked for it: the steps decide who checks work and when the owner is asked.",
            "project flow",
            "",
            true,
        ),
        (
            "step_next",
            "Take an available step or see why none is free.",
            "project",
            "can",
            true,
        ),
        (
            "step_beat",
            "Report progress on a held step.",
            "project task_key take",
            "says",
            true,
        ),
        (
            "step_done",
            "Answer a held step. Include the artifact when required.",
            "project task_key take answer",
            "note flags artifact_uri artifact_hash artifact_text",
            true,
        ),
        (
            "ref_upsert",
            "Register an immutable reference or reuse its SHA-256 match.",
            "project title version sha256",
            "uri text_excerpt",
            true,
        ),
        (
            "spec_draft",
            "Start a spec by title or copy an existing spec into a new draft.",
            "project content",
            "title spec_key",
            true,
        ),
        (
            "req_upsert",
            "Add or update a draft requirement and its reference links.",
            "project spec_key rev title body",
            "req_key ref_keys",
            true,
        ),
        (
            "req_remove",
            "Delete a draft requirement and its criteria and links only with explicit human consent for this target and revision.",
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
            "spec_approve",
            "Approve this draft revision and detect drift only after explicit human consent for this revision.",
            "project spec_key rev confirm",
            "note",
            true,
        ),
        (
            "spec_get",
            "Read a spec with requirements, criteria and references.",
            "project spec_key",
            "rev",
            false,
        ),
        (
            "task_plan",
            "Plan draft tasks pinned to an approved spec revision.",
            "project spec_key rev tasks",
            "",
            true,
        ),
        (
            "task_list",
            "List tasks by state, risk or spec.",
            "project",
            "state risk spec_key limit cursor",
            false,
        ),
        (
            "task_get",
            "Read a task with criteria, active evidence, attention and grant.",
            "project task_key",
            "",
            false,
        ),
        (
            "task_dispatch",
            "Dispatch ready tasks and report blocked dependencies.",
            "project task_keys",
            "",
            true,
        ),
        (
            "task_claim",
            "Claim a dispatched task and read its pinned criteria.",
            "project task_key",
            "agent_name",
            true,
        ),
        (
            "task_submit_artifact",
            "Bind an artifact. A changed hash voids earlier attestations. The text is stored with the task and shown to reviewers. Once the task is finished it cannot be deleted. Never include secrets.",
            "project task_key artifact_uri artifact_hash",
            "ambiguity summary artifact_text",
            true,
        ),
        (
            "task_flag_ambiguity",
            "Escalate an ambiguity for human review.",
            "project task_key reason",
            "",
            true,
        ),
        (
            "attest_submit",
            "Submit independent evidence for the bound hash and evaluate gates.",
            "project task_key ac_key artifact_hash status",
            "score summary evidence_uri attestor",
            true,
        ),
        (
            "task_evaluate",
            "Re-evaluate task gates and policy.",
            "project task_key",
            "",
            true,
        ),
        (
            "attention_list",
            "List attention items and stop reasons.",
            "project",
            "status limit cursor",
            false,
        ),
        (
            "attention_resolve",
            "Resolve an open item only with explicit human consent for this decision. Override requires specific direction and a comment.",
            "project attention_key decision confirm",
            "override comment to_rev ac_keys",
            true,
        ),
    ];
    definitions.into_iter().map(|(name,description,required,optional,write)|{
        let optional=if write{format!("{optional} actor idempotency_key")}else{optional.into()};
        let mut schema=object(required,&optional);
        match name{
            "spec_draft"=>schema["oneOf"]=json!([{"required":["title"]},{"required":["spec_key"]}]),
            "step_done"=>{
                schema["properties"]["note"]=json!({"type":"string","maxLength":4000});
                schema["properties"]["artifact_uri"]=json!({"type":"string","minLength":1,"maxLength":1024});
                schema["dependentRequired"]=json!({"artifact_uri":["artifact_hash"],"artifact_hash":["artifact_uri"],"artifact_text":["artifact_uri","artifact_hash"]});
            },
            "flow_get"=>schema["properties"]["version"]=json!({"type":"integer","minimum":1}),
            "attention_list"=>schema["properties"]["status"]=json!({"type":"string","enum":["OPEN","RESOLVED"]}),
            "attention_resolve"=>schema["allOf"]=json!([
                {"if":{"required":["override"]},"then":{"properties":{"decision":{"const":"APPROVE"}}}},
                {"if":{"required":["override"],"properties":{"override":{"const":true}}},"then":{"required":["comment"],"properties":{"comment":{"pattern":"\\S"}}}},
                {"if":{"properties":{"decision":{"const":"REPIN_SPEC"}}},"then":{"required":["to_rev","ac_keys"]},"else":{"not":{"anyOf":[{"required":["to_rev"]},{"required":["ac_keys"]}]}}}
            ]),
            _=>{}
        }
        rmcp::model::Tool::new(name,description,schema.as_object().cloned().unwrap_or_default())
    }).collect()
}

#[test]
fn a3_safe_error_details_for_flow() {
    use serde_json::json;

    let render = |details| {
        let error = crate::client::ClientError::Api {
            status: 400,
            code: "VALIDATION_ERROR".into(),
            message: "untrusted".into(),
            details: Some(details),
        };
        super::proxy_response(Err(error))["error"]["details"].clone()
    };
    let flow = json!({"field":"flow","reason":"NO_WORK","at":"review"});
    assert_eq!(render(flow.clone()), flow);
    for details in [
        json!({"field":"flow","reason":"UNKNOWN_REASON","at":"bad name"}),
        json!({"field":"flow","at":"a".repeat(41)}),
        json!({"field":"flow","reason":true,"at":["review"]}),
    ] {
        assert_eq!(render(details), json!({"field":"flow"}));
    }
    assert_eq!(render(json!({"field":42})), Value::Null);
}

//! Trust submitted evidence; the core oracle alone classifies scores and gates.
use crate::{
    Audit, Response, Store, StoreError as Error, Write,
    submit::{ProofTask, hash, request, string},
    write::IdTable,
};
use deliver_core::{
    policy::{CriterionInput, EvaluationInput, ProofInput, Triage, evaluate},
    transition::Action,
    types::{AcKey, CriterionRule, TaskState},
};
use rusqlite::params;
use serde_json::{Value, json};

pub(crate) fn reason_items(reasons: Vec<deliver_core::policy::GateReason>) -> Vec<Value> {
    let mut items = Vec::new();
    for reason in reasons {
        use deliver_core::types::AttentionReason::*;
        let detail = match reason.reason {
            FlagNotAllowed => "Flag requires review",
            LowRiskRequired => "Automatic delivery requires low risk",
            HumanCriterion => "A criterion requires human review",
            GateFailed => "The active receipt reports failure",
            EvalBorderline => "The score is in the borderline band",
            MissingEvidence => "No receipt submitted",
            StaleEvidence => "Only voided receipts remain",
            AmbiguityFlagged => "An ambiguity is unresolved",
            TriesUsed => "The tries for a step are used up",
            SpecDrift => "The pinned specification has drifted",
        };
        let mut item = json!({"code":reason.reason,"detail":detail});
        if let Some(flag) = reason.flag {
            item["flag"] = json!(flag.name);
            let detail = format!(
                "{}: {} — {}",
                flag.name,
                flag.means,
                flag.because.join("; ")
            );
            item["detail"] = json!(detail.chars().take(4000).collect::<String>());
        }
        if let Some(ac) = reason.ac_key {
            item["ac_key"] = json!(ac);
        }
        items.push(item);
    }

    items
}

impl Write<'_> {
    pub(crate) fn evidence(&self, key: &str) -> Result<ProofTask, Error> {
        let mut task = self.proof_task(key)?;
        if task.flow {
            task.snapshot.flow_flags =
                Some(crate::steps::task_flags(self.db, &task.id)?.unwrap_or_default());
        }
        // Start from every link. A wrong-project or wrong-pin join must fail,
        // not silently reduce the required set. Retain one stale marker per AC.
        let mut stmt = self.db.prepare_cached(
            "SELECT c.ac_key,c.kind,c.threshold,c.borderline_min,c.rule_json,
             r.id,a.status,a.score,a.artifact_hash,a.project_id,a.voided_at IS NULL FROM
             task_criteria tc
             JOIN tasks t ON t.id=tc.task_id
             LEFT JOIN criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
             LEFT JOIN requirements r ON r.id=c.requirement_id AND r.spec_rev_id=t.spec_rev_id AND
             r.project_id=t.project_id
             LEFT JOIN attestations a ON a.id=(SELECT id FROM attestations
             WHERE task_id=tc.task_id AND criterion_id=tc.criterion_id ORDER BY voided_at IS NULL
             DESC,id DESC LIMIT 1)
             WHERE tc.task_id=? AND t.project_id=?",
        )?;
        let mut rows = stmt.query(params![task.id, self.project_id])?;
        while let Some(row) = rows.next()? {
            row.get::<_, Option<String>>(5)?.ok_or(Error::InvalidData)?;
            let ac_key: AcKey = row
                .get::<_, String>(0)?
                .parse()
                .map_err(|_| Error::InvalidData)?;
            let rule_json: Value =
                serde_json::from_str(&row.get::<_, String>(4)?).map_err(|_| Error::InvalidData)?;
            let rule: CriterionRule = serde_json::from_value(json!({
                "kind": row.get::<_, String>(1)?,
                "threshold": row.get::<_, Option<f64>>(2)?,
                "borderline_min": row.get::<_, Option<f64>>(3)?,
                "rule_json": rule_json,
            }))
            .map_err(|_| Error::InvalidData)?;
            if let Some(status) = row.get::<_, Option<String>>(6)? {
                if row.get::<_, String>(9)? != self.project_id {
                    return Err(Error::InvalidData);
                }
                let active = row.get::<_, bool>(10)?;
                if active && row.get::<_, Option<String>>(8)? != task.hash {
                    return Err(Error::InvalidData);
                }
                task.snapshot.proofs.push(ProofInput {
                    ac_key: ac_key.clone(),
                    status: status.parse().map_err(|_| Error::InvalidData)?,
                    score: row.get(7)?,
                    fresh: active,
                });
            }
            task.snapshot.criteria.push(CriterionInput { ac_key, rule });
        }
        Ok(task)
    }

    fn triage(
        &self,
        task: ProofTask,
        key: &str,
        state: TaskState,
        explicit: bool,
    ) -> Result<Value, Error> {
        let snapshot = task.snapshot;
        // The transition guards the action. Re-evaluate the persisted snapshot
        // for ordered awaiting keys and reasons (not exposed by the state alone).
        let input = EvaluationInput {
            flow_flags: snapshot.flow_flags,
            risk: snapshot.risk,
            criteria: snapshot.criteria,
            proofs: snapshot.proofs,
            ambiguity_flag: snapshot.ambiguity_flag,
            drift_flag: snapshot.drift_flag,
        };
        let outcome = evaluate(&input, explicit).map_err(|_| Error::InvalidData)?;
        let mut data = json!({"task_state":state,"missing_gates":[],"reasons":[]});
        self.db.execute(
            "UPDATE tasks SET state=?,updated_at=? WHERE id=? AND project_id=?",
            params![state.to_string(), self.now, task.id, self.project_id],
        )?;
        if snapshot.state == TaskState::Submitted {
            self.event("task.evaluating", key, &json!({"task_key":key}))?;
        }
        match (state, outcome) {
            (TaskState::Evaluating, Triage::Waiting { awaiting }) => {
                data["decision"] = json!("WAITING");
                data["missing_gates"] = json!(awaiting);
            }
            (TaskState::NeedsAttention, Triage::NeedsAttention { reasons }) => {
                let items = reason_items(reasons);
                data["decision"] = json!("NEEDS_ATTENTION");
                data["missing_gates"] = json!(
                    items
                        .iter()
                        .filter(|r| matches!(
                            r["code"].as_str(),
                            Some("MISSING_EVIDENCE" | "STALE_EVIDENCE")
                        ))
                        .map(|r| &r["ac_key"])
                        .collect::<Vec<_>>()
                );
                data["reasons"] = json!(items);
                data["attention_key"] = json!(self.open_attention(&task.id, key, items)?);
            }
            (TaskState::Delivered, Triage::Auto) => {
                data["decision"] = json!("AUTO");
                data["grant_key"] = json!(self.issue_auto(&task.id, key)?);
            }
            _ => return Err(Error::InvalidData),
        }
        Ok(data)
    }
}
impl Store {
    pub fn attest(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
        body: &Value,
    ) -> Result<Response, Error> {
        let req = request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/attestations",
            body,
            &[
                "ac_key",
                "artifact_hash",
                "status",
                "score",
                "summary",
                "evidence_uri",
                "attestor",
            ],
        )?;
        let hash = hash(body)?;
        let ac = body["ac_key"].as_str().ok_or(Error::Validation)?;
        let status = body["status"].as_str().ok_or(Error::Validation)?;
        let score = body
            .get("score")
            .map(|v| v.as_f64().ok_or(Error::Validation))
            .transpose()?;
        let proof = ProofInput {
            ac_key: ac.parse().map_err(|_| Error::Validation)?,
            status: status.parse().map_err(|_| Error::Validation)?,
            score,
            fresh: true,
        };
        let attestor = string(body, "attestor", 128)?.unwrap_or(audit.actor);
        string(body, "summary", 2000)?;
        let uri = string(body, "evidence_uri", 1024)?;
        if attestor.trim().is_empty() || uri.is_some_and(|u| u.trim().is_empty()) {
            return Err(Error::Validation);
        }
        self.write(req, |w| {
            let task = w.evidence(key)?;
            if task.flow {
                return Err(Error::InvalidTransition);
            }
            let state = task.guard(Action::SubmitReceipt {
                proof,
                bound_to_current: task.hash.as_deref() == Some(hash),
            })?;
            let att = w.record_proof(&task, key, body)?;
            let mut data = w.triage(w.evidence(key)?, key, state, false)?;
            data["att_key"] = json!(att);
            Ok(data)
        })
    }
    pub fn evaluate_task(
        &self,
        audit: Audit<'_>,
        slug: &str,
        key: &str,
    ) -> Result<Response, Error> {
        let req = request(
            audit,
            slug,
            key,
            "/api/v1/projects/{slug}/tasks/{task_key}/evaluate",
            &json!({}),
            &[],
        )?;
        self.write(req, |w| {
            if w.proof_task(key)?.flow {
                return Err(Error::InvalidTransition);
            }
            w.decide(key)
        })
    }
}
impl Write<'_> {
    pub(crate) fn record_proof(
        &self,
        task: &ProofTask,
        key: &str,
        body: &Value,
    ) -> Result<String, Error> {
        let ac = body["ac_key"].as_str().ok_or(Error::Validation)?;
        let hash = hash(body)?;
        let status = body["status"].as_str().ok_or(Error::Validation)?;
        let score = body["score"].as_f64();
        let attestor = body["attestor"].as_str().unwrap_or(self.audit.actor);
        let summary = body["summary"].as_str();
        let uri = body["evidence_uri"].as_str();
        let criterion: String = self.db.query_row(
            "SELECT id FROM criteria WHERE project_id=? AND ac_key=?",
            params![self.project_id, ac],
            |r| r.get(0),
        )?;
        self.void_receipts(task, key, Some(&criterion), "SUPERSEDED")?;
        let att = self.allocate("ATT")?;
        self.db.execute(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,
             status,score,evidence_summary,evidence_uri,attestor,source,created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                self.next_id(IdTable::Attestations)?,
                self.project_id,
                att,
                task.id,
                criterion,
                hash,
                status,
                score,
                summary,
                uri,
                attestor,
                self.audit.source.to_string(),
                self.now
            ],
        )?;
        self.event(
            "attestation.submitted",
            &att,
            &json!({
                "task_key":key,
                "ac_key":ac,
                "artifact_hash":hash,
                "status":status,
                "score":score
            }),
        )?;
        Ok(att)
    }
    pub(crate) fn decide(&self, key: &str) -> Result<Value, Error> {
        let task = self.evidence(key)?;
        let state = task.guard(Action::Evaluate { explicit: true })?;
        self.triage(task, key, state, true)
    }
}

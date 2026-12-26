use crate::{
    Audit, Response, Store, StoreError as Error, Write,
    submit::{ProofTask, hash, request, string},
    write::IdTable,
};
use novalit_core::types::{AcKey, AttestationStatus, CriterionKind, TaskState};
use rusqlite::params;
use serde_json::{Value, json};

impl Write<'_> {
    pub(crate) fn evidence(&self, key: &str) -> Result<ProofTask, Error> {
        let mut task = self.proof_task(key)?;
        let mut stmt=self.db.prepare_cached("SELECT c.ac_key,c.public_kind,r.id,a.status,a.artifact_hash,a.project_id
 FROM task_criteria tc JOIN tasks t ON t.id=tc.task_id
 LEFT JOIN current_criteria c ON c.id=tc.criterion_id AND c.project_id=t.project_id
 LEFT JOIN requirements r ON r.id=c.requirement_id AND r.spec_rev_id=t.spec_rev_id AND r.project_id=t.project_id
 LEFT JOIN attestations a ON a.task_id=t.id AND a.criterion_id=c.id AND a.voided_at IS NULL
 WHERE t.id=? AND t.project_id=? ORDER BY length(c.ac_key),c.ac_key")?;
        let mut rows = stmt.query(params![task.id, self.project_id])?;
        while let Some(r) = rows.next()? {
            r.get::<_, Option<String>>(2)?.ok_or(Error::InvalidData)?;
            let ac = r.get::<_, String>(0)?;
            ac.parse::<AcKey>().map_err(|_| Error::InvalidData)?;
            let kind = r
                .get::<_, String>(1)?
                .parse()
                .map_err(|_| Error::InvalidData)?;
            let status = r.get::<_, Option<String>>(3)?;
            if status.is_some()
                && (r.get::<_, String>(5)? != self.project_id
                    || r.get::<_, Option<String>>(4)? != task.hash)
            {
                return Err(Error::InvalidData);
            }
            task.keys.push(ac);
            task.snapshot
                .checks
                .push((kind, status.map(|s| s == "PASS")));
        }
        if task.keys.is_empty() {
            return Err(Error::InvalidData);
        }
        Ok(task)
    }
    pub(crate) fn decide(&self, key: &str) -> Result<Value, Error> {
        let task = self.evidence(key)?;
        let state = task.snapshot.outcome();
        let mut data = json!({"task_state":state,"reasons":[]});
        let pending = if state == TaskState::Delivered {
            self.pending_spec(&task.id)?
        } else {
            None
        };
        if state != TaskState::Open {
            self.set_task_state(&task.id, state)?;
        }
        match state {
            TaskState::Open => data["decision"] = json!("WAITING"),
            TaskState::NeedsAttention => {
                let reasons = vec![
                    json!({"code":"HUMAN_CRITERION","detail":"Only your approval is missing."}),
                ];
                data["decision"] = json!(state);
                data["reasons"] = json!(reasons);
                data["attention_key"] = json!(self.open_attention(&task.id, key, reasons)?);
            }
            TaskState::Delivered => {
                data["decision"] = json!("AUTO");
                data["grant_key"] = json!(self.issue_auto(&task.id, key)?);
                if let Some(sid) = pending {
                    self.check_proven(&sid)?;
                }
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
                "summary",
                "evidence_uri",
                "attestor",
                "light",
            ],
        )?;
        let hash = hash(body)?;
        let ac = body["ac_key"].as_str().ok_or(Error::Validation)?;
        let status = body["status"].as_str().ok_or(Error::Validation)?;
        status
            .parse::<AttestationStatus>()
            .map_err(|_| Error::Validation)?;
        ac.parse::<AcKey>().map_err(|_| Error::Validation)?;
        let attestor = string(body, "attestor", 128)?.unwrap_or(audit.actor);
        string(body, "summary", 2000)?;
        let uri = string(body, "evidence_uri", 1024)?;
        if attestor.trim().is_empty() || uri.is_some_and(|u| u.trim().is_empty()) {
            return Err(Error::Validation);
        }
        self.write(req, |w| {
            let task = w.evidence(key)?;
            if !task.snapshot.can_attest() {
                return Err(Error::InvalidTransition);
            }
            if task.hash.as_deref() != Some(hash) {
                return Err(Error::ArtifactHashMismatch);
            }
            if !task
                .keys
                .iter()
                .zip(&task.snapshot.checks)
                .any(|(k, (kind, _))| k == ac && *kind == CriterionKind::Proof)
            {
                return Err(Error::Validation);
            }
            w.db.execute(
                "UPDATE tasks SET state='SUBMITTED',updated_at=? WHERE id=?",
                params![w.now, task.id],
            )?;
            let att = w.record_proof(&task, key, body)?;
            let mut data = w.decide(key)?;
            data["att_key"] = json!(att);
            Ok(data)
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
        let attestor = body["attestor"].as_str().unwrap_or(self.audit.actor);
        let summary = body["summary"].as_str();
        let uri = body["evidence_uri"].as_str();
        let light = body
            .get("light")
            .map(novalit_core::light::Light::from_body)
            .transpose()
            .map_err(Error::InvalidLight)?;
        let blank = light
            .as_ref()
            .and_then(|l| l.text())
            .is_some_and(|s| s.trim().is_empty());
        if blank || (status == "PASS" && light.is_none()) {
            return Err(Error::InvalidLight(if status == "PASS" {
                novalit_core::light::MISSING
            } else {
                "Leave out light or send more than spaces."
            }));
        }
        let criterion: String = self.db.query_row(
            "SELECT id FROM criteria WHERE project_id=? AND ac_key=?",
            params![self.project_id, ac],
            |r| r.get(0),
        )?;
        self.void_receipts(task, key, Some(&criterion), "SUPERSEDED")?;
        let att = self.allocate("ATT")?;
        let id = self.next_id(IdTable::Attestations)?;
        self.db.execute(
            "INSERT INTO attestations(id,project_id,att_key,task_id,criterion_id,artifact_hash,
             status,evidence_summary,evidence_uri,attestor,source,created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                id,
                self.project_id,
                att,
                task.id,
                criterion,
                hash,
                status,
                summary,
                uri,
                attestor,
                self.audit.source.to_string(),
                self.now
            ],
        )?;
        if let Some(light) = light {
            let digest = novalit_core::canonical::sha256_hex(&light.bytes).to_string();
            self.db.execute("INSERT INTO result_light(result_id,kind,sha256,size_bytes,content,created_at) VALUES(?,?,?,?,?,?)",
                params![id,light.kind,digest,light.bytes.len() as i64,light.bytes,self.now])?;
        }
        self.event(
            "attestation.submitted",
            &att,
            &json!({
                "task_key":key,
                "ac_key":ac,
                "artifact_hash":hash,
                "status":status,
            }),
        )?;
        Ok(att)
    }
}

CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  TEXT NOT NULL,
  checksum    TEXT NOT NULL
);

CREATE TABLE projects (
  id           TEXT PRIMARY KEY NOT NULL,
  slug         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  description  TEXT,
  archived_at  TEXT,
  created_at   TEXT NOT NULL
);

CREATE TABLE project_counters (
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  prefix       TEXT NOT NULL CHECK (prefix IN ('REF','SPEC','REQ','AC','TASK','ATT','ATN','GRT','WH')),
  next_val     INTEGER NOT NULL DEFAULT 1 CHECK (next_val >= 1),
  PRIMARY KEY (project_id, prefix)
);

-- Step 1: Immutable References
CREATE TABLE refs (
  id            TEXT PRIMARY KEY NOT NULL,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  ref_key       TEXT NOT NULL,
  title         TEXT NOT NULL,
  version       TEXT NOT NULL,
  uri           TEXT,
  sha256        TEXT NOT NULL,
  text_excerpt  TEXT CHECK (text_excerpt IS NULL OR length(CAST(text_excerpt AS BLOB)) <= 262144),
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  UNIQUE (project_id, ref_key),
  UNIQUE (project_id, sha256)
);

CREATE VIRTUAL TABLE refs_fts USING fts5(
  title,
  text_excerpt,
  content='refs',
  content_rowid='rowid'
);

CREATE TRIGGER refs_ai AFTER INSERT ON refs BEGIN
  INSERT INTO refs_fts(rowid, title, text_excerpt) VALUES (new.rowid, new.title, new.text_excerpt);
END;

CREATE TRIGGER refs_ad AFTER DELETE ON refs BEGIN
  INSERT INTO refs_fts(refs_fts, rowid, title, text_excerpt) VALUES ('delete', old.rowid, old.title, old.text_excerpt);
END;

-- Steps 2–4: Specs, Revisions, Requirements & Typed Acceptance Criteria (RDD/TDD/EDD)
CREATE TABLE specs (
  id          TEXT PRIMARY KEY NOT NULL,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  spec_key    TEXT NOT NULL,
  title       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (project_id, spec_key)
);

CREATE TABLE spec_revisions (
  id             TEXT PRIMARY KEY NOT NULL,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  spec_id        TEXT NOT NULL REFERENCES specs(id) ON DELETE RESTRICT,
  rev            INTEGER NOT NULL CHECK (rev >= 1),
  status         TEXT NOT NULL CHECK (status IN ('DRAFT','APPROVED','SUPERSEDED')),
  content        TEXT NOT NULL,
  content_hash   TEXT NOT NULL,
  approval_note  TEXT,
  approved_by    TEXT,
  approved_at    TEXT,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  UNIQUE (spec_id, rev)
);

CREATE TABLE requirements (
  id           TEXT PRIMARY KEY NOT NULL,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  spec_rev_id  TEXT NOT NULL REFERENCES spec_revisions(id) ON DELETE RESTRICT,
  lineage_id   TEXT NOT NULL,
  req_key      TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  content_hash TEXT NOT NULL, -- sha256 of normalized title+body+ref_ids+criteria for SPEC_DRIFT diffing
  created_at   TEXT NOT NULL,
  UNIQUE(spec_rev_id,lineage_id), UNIQUE (project_id, req_key)
);

CREATE TABLE requirement_refs (
  requirement_id  TEXT NOT NULL REFERENCES requirements(id) ON DELETE RESTRICT,
  ref_id          TEXT NOT NULL REFERENCES refs(id) ON DELETE RESTRICT,
  PRIMARY KEY (requirement_id, ref_id)
);

CREATE TABLE criteria (
  id              TEXT PRIMARY KEY NOT NULL,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  requirement_id  TEXT NOT NULL REFERENCES requirements(id) ON DELETE RESTRICT,
  lineage_id      TEXT NOT NULL,
  ac_key          TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('SPEC','DETERMINISTIC','EVAL','HUMAN')),
  description     TEXT NOT NULL,
  threshold       REAL CHECK (threshold IS NULL OR (threshold >= 0.0 AND threshold <= 1.0)),
  borderline_min  REAL CHECK (borderline_min IS NULL OR (borderline_min >= 0.0 AND borderline_min <= 1.0)),
  rule_json       TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  CHECK (borderline_min IS NULL OR threshold IS NULL OR borderline_min <= threshold),
  UNIQUE(requirement_id,lineage_id), UNIQUE (project_id, ac_key),
  CHECK (json_valid(rule_json) AND json_type(rule_json)='object'),
  CHECK ((kind='EVAL' AND threshold IS NOT NULL) OR (kind<>'EVAL' AND threshold IS NULL AND borderline_min IS NULL))
);

-- Step 5: Tasks & Dependency DAG
CREATE TABLE tasks (
  id               TEXT PRIMARY KEY NOT NULL,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  task_key         TEXT NOT NULL,
  spec_id          TEXT NOT NULL REFERENCES specs(id) ON DELETE RESTRICT,
  spec_rev_id      TEXT NOT NULL REFERENCES spec_revisions(id) ON DELETE RESTRICT,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  risk             TEXT NOT NULL CHECK (risk IN ('low','medium','high')),
  state            TEXT NOT NULL CHECK (state IN (
                     'DRAFT','READY','DISPATCHED','IN_PROGRESS','SUBMITTED',
                     'EVALUATING','NEEDS_ATTENTION','DELIVERED','REJECTED','CANCELED'
                   )),
  target_uri       TEXT,
  claimed_by       TEXT,
  artifact_uri     TEXT,
  artifact_hash    TEXT,
  ambiguity_flag   INTEGER NOT NULL DEFAULT 0 CHECK (ambiguity_flag IN (0,1)),
  ambiguity_note   TEXT,
  spec_drift_flag  INTEGER NOT NULL DEFAULT 0 CHECK (spec_drift_flag IN (0,1)),
  spec_drift_rev   INTEGER,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (project_id, task_key)
);

CREATE TABLE task_dependencies (
  task_id        TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  depends_on_id  TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  CHECK (task_id <> depends_on_id),
  PRIMARY KEY (task_id, depends_on_id)
);

CREATE TABLE task_criteria (
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  criterion_id  TEXT NOT NULL REFERENCES criteria(id) ON DELETE RESTRICT,
  PRIMARY KEY (task_id, criterion_id)
);

-- Step 6: Append-Only Hash-Bound Attestations
CREATE TABLE attestations (
  id                TEXT PRIMARY KEY NOT NULL,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  att_key           TEXT NOT NULL,
  task_id           TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  criterion_id      TEXT NOT NULL REFERENCES criteria(id) ON DELETE RESTRICT,
  artifact_hash     TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('PASS','FAIL','BORDERLINE')),
  score             REAL CHECK (score IS NULL OR (score >= 0.0 AND score <= 1.0)),
  evidence_summary  TEXT,
  evidence_uri      TEXT,
  attestor          TEXT NOT NULL,
  source            TEXT NOT NULL CHECK (source IN ('cli','mcp','http','web','system')),
  voided_at         TEXT,
  void_reason       TEXT,
  created_at        TEXT NOT NULL,
  CHECK ((voided_at IS NULL) = (void_reason IS NULL)),
  UNIQUE (project_id, att_key)
);

-- Step 7: Attention Queue & Immutable Hash-Chained Delivery Grants
CREATE TABLE attention_items (
  id            TEXT PRIMARY KEY NOT NULL,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  atn_key       TEXT NOT NULL,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  reasons_json  TEXT NOT NULL CHECK(json_valid(reasons_json) AND json_array_length(reasons_json)>0), -- JSON array of { code: attention_reason, detail, ac_key? }
  status        TEXT NOT NULL CHECK (status IN ('OPEN','RESOLVED')),
  decision      TEXT CHECK (decision IS NULL OR decision IN ('APPROVE','REQUEST_REVISION','REJECT','REPIN_SPEC','CANCEL')),
  comment       TEXT,
  resolved_by   TEXT,
  resolved_src  TEXT CHECK (resolved_src IS NULL OR resolved_src IN ('cli','mcp','http','web','system')),
  resolved_at   TEXT,
  created_at    TEXT NOT NULL,
  CHECK ((status='OPEN' AND decision IS NULL AND resolved_at IS NULL) OR
         (status='RESOLVED' AND decision IS NOT NULL AND resolved_at IS NOT NULL)),
  UNIQUE (project_id, atn_key)
);

CREATE TABLE delivery_grants (
  id               TEXT PRIMARY KEY NOT NULL,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  grant_key        TEXT NOT NULL,
  task_id          TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE RESTRICT,
  spec_rev_id      TEXT NOT NULL REFERENCES spec_revisions(id) ON DELETE RESTRICT,
  artifact_uri     TEXT NOT NULL,
  artifact_hash    TEXT NOT NULL,
  attestation_ids  TEXT NOT NULL, -- JSON array of ATT ULIDs used as proof
  mode                  TEXT NOT NULL CHECK (mode IN ('AUTO','HUMAN_APPROVED','HUMAN_OVERRIDE')),
  override_reasons_json TEXT CHECK (override_reasons_json IS NULL OR (json_valid(override_reasons_json) AND json_array_length(override_reasons_json)>0)),
  approved_by           TEXT,
  prev_hash             TEXT NOT NULL, -- 'GENESIS' for first grant in project
  grant_hash            TEXT NOT NULL UNIQUE, -- see §6
  issued_at             TEXT NOT NULL,
  CHECK ((mode='HUMAN_OVERRIDE') = (override_reasons_json IS NOT NULL)),
  UNIQUE (project_id, grant_key)
);

-- Audit Events, Idempotency & Webhook Outbox
CREATE TABLE events (
  id          TEXT PRIMARY KEY NOT NULL,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  type        TEXT NOT NULL,
  entity_key  TEXT NOT NULL,
  actor       TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('cli','mcp','http','web','system')),
  payload     TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL
);

CREATE TABLE idempotency_keys (
  scope         TEXT NOT NULL, -- '<project_id>:<route_or_tool>'
  idem_key      TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status_code   INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  PRIMARY KEY (scope, idem_key)
);

CREATE TABLE webhooks (
  id          TEXT PRIMARY KEY NOT NULL,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  wh_key      TEXT NOT NULL,
  url         TEXT NOT NULL,
  events_json TEXT NOT NULL, -- JSON array of event types, or ["*"]
  secret_ref  TEXT NOT NULL, -- 'env:VAR_NAME' (resolved at send time)
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at  TEXT NOT NULL,
  UNIQUE (project_id, wh_key)
);

CREATE TABLE webhook_outbox (
  id              TEXT PRIMARY KEY NOT NULL,
  webhook_id      TEXT NOT NULL REFERENCES webhooks(id) ON DELETE RESTRICT,
  event_id        TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  status          TEXT NOT NULL CHECK (status IN ('PENDING','DELIVERING','SENT','DEAD')),
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 6),
  lease_token     TEXT,
  lease_until     TEXT,
  next_attempt_at TEXT NOT NULL,
  last_error      TEXT,
  sent_at         TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE(webhook_id,event_id),
  CHECK ((status='DELIVERING' AND lease_token IS NOT NULL AND lease_until IS NOT NULL) OR (status<>'DELIVERING' AND lease_token IS NULL AND lease_until IS NULL))
);

-- Fast project-scoped listing & filtering
CREATE INDEX idx_refs_project_created         ON refs(project_id, created_at DESC);
CREATE INDEX idx_specs_project_key            ON specs(project_id, spec_key);
CREATE INDEX idx_spec_revs_spec_status        ON spec_revisions(spec_id, status);
CREATE UNIQUE INDEX idx_spec_revs_one_approved
  ON spec_revisions(spec_id) WHERE status = 'APPROVED';

-- Tasks board, dispatch & drift queries
CREATE INDEX idx_tasks_project_state          ON tasks(project_id, state, id);
CREATE INDEX idx_tasks_project_risk_state     ON tasks(project_id, risk, state);
CREATE INDEX idx_tasks_spec_rev               ON tasks(spec_rev_id, state);
CREATE INDEX idx_task_deps_depends_on         ON task_dependencies(depends_on_id);

-- Active (non-voided) attestations lookup during gate evaluation
CREATE UNIQUE INDEX idx_att_task_active
  ON attestations(task_id, criterion_id)
  WHERE voided_at IS NULL;
CREATE INDEX idx_att_task_created             ON attestations(task_id, created_at DESC);

-- Attention Queue: enforce at most one OPEN attention item per task
CREATE UNIQUE INDEX idx_atn_one_open_per_task
  ON attention_items(task_id) WHERE status = 'OPEN';
CREATE INDEX idx_atn_project_status           ON attention_items(project_id, status, created_at DESC);

-- Grant chain traversal & audit stream
CREATE INDEX idx_grants_project_issued        ON delivery_grants(project_id, issued_at DESC);
CREATE INDEX idx_events_project_id            ON events(project_id, id);

-- Webhook outbox worker poll
CREATE INDEX idx_outbox_due
  ON webhook_outbox(status, next_attempt_at)
  WHERE status = 'PENDING';
CREATE UNIQUE INDEX one_draft ON spec_revisions(spec_id) WHERE status='DRAFT';
CREATE UNIQUE INDEX chain_link ON delivery_grants(project_id,prev_hash);
CREATE INDEX expiry ON idempotency_keys(expires_at);
CREATE INDEX expired_lease ON webhook_outbox(lease_until) WHERE status='DELIVERING';
CREATE INDEX receipts_page ON attestations(task_id,id);
CREATE INDEX hook_page ON webhook_outbox(webhook_id,id);
CREATE INDEX drift ON tasks(project_id,spec_id,id);
CREATE INDEX queue_page ON attention_items(project_id,status,id);
CREATE INDEX refs_page ON refs(project_id,id);
CREATE INDEX specs_page ON specs(project_id,id);
CREATE INDEX tasks_page ON tasks(project_id,id);
CREATE INDEX attention_items_page ON attention_items(project_id,id);
CREATE INDEX delivery_grants_page ON delivery_grants(project_id,id);
CREATE INDEX webhooks_page ON webhooks(project_id,id);
CREATE TRIGGER refs_no_UPDATE BEFORE UPDATE ON refs
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER refs_no_DELETE BEFORE DELETE ON refs
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER events_no_UPDATE BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER events_no_DELETE BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER delivery_grants_no_UPDATE BEFORE UPDATE ON delivery_grants
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER delivery_grants_no_DELETE BEFORE DELETE ON delivery_grants
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER attestations_no_UPDATE BEFORE UPDATE ON attestations WHEN OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL OR NEW.void_reason IS NULL OR
  OLD.id IS NOT NEW.id OR
  OLD.project_id IS NOT NEW.project_id OR
  OLD.att_key IS NOT NEW.att_key OR
  OLD.task_id IS NOT NEW.task_id OR
  OLD.criterion_id IS NOT NEW.criterion_id OR
  OLD.artifact_hash IS NOT NEW.artifact_hash OR
  OLD.status IS NOT NEW.status OR
  OLD.score IS NOT NEW.score OR
  OLD.evidence_summary IS NOT NEW.evidence_summary OR
  OLD.evidence_uri IS NOT NEW.evidence_uri OR
  OLD.attestor IS NOT NEW.attestor OR
  OLD.source IS NOT NEW.source OR
  OLD.created_at IS NOT NEW.created_at
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER attestations_no_DELETE BEFORE DELETE ON attestations
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER task_rebind BEFORE UPDATE OF artifact_hash,spec_rev_id ON tasks
WHEN NEW.artifact_hash IS NOT OLD.artifact_hash OR NEW.spec_rev_id IS NOT OLD.spec_rev_id
BEGIN
  UPDATE attestations SET voided_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    void_reason=CASE WHEN NEW.spec_rev_id IS NOT OLD.spec_rev_id THEN 'REPIN_SPEC' ELSE 'ARTIFACT_HASH_CHANGED' END
    WHERE task_id=OLD.id AND voided_at IS NULL;
END;
CREATE TRIGGER receipt_binding BEFORE INSERT ON attestations
WHEN NOT EXISTS (SELECT 1 FROM tasks t JOIN task_criteria tc ON tc.task_id=t.id
 WHERE t.id=NEW.task_id AND t.project_id=NEW.project_id AND tc.criterion_id=NEW.criterion_id
 AND t.artifact_hash=NEW.artifact_hash AND t.state IN ('SUBMITTED','EVALUATING'))
BEGIN SELECT RAISE(ABORT,'binding'); END;

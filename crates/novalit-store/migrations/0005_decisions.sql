-- Sequence numbers also order writes with the same timestamp.
CREATE TABLE spec_decisions (
  id INTEGER PRIMARY KEY,
  spec_rev_id TEXT NOT NULL REFERENCES spec_revisions(id),
  state TEXT NOT NULL CHECK(state IN ('WRITING','PROPOSED','CHANGES','REJECTED')),
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  words TEXT,
  CHECK ((state IN ('CHANGES','REJECTED')) = (words IS NOT NULL))
);
CREATE INDEX proven_revisions ON events(project_id,entity_key) WHERE type='spec.proven';
CREATE INDEX decisions_by_revision ON spec_decisions(spec_rev_id,id);
CREATE TRIGGER spec_decisions_no_UPDATE BEFORE UPDATE ON spec_decisions
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER spec_decisions_no_DELETE BEFORE DELETE ON spec_decisions
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE VIEW revision_proposals AS
SELECT v.id, CASE WHEN v.status='DRAFT' THEN
  json_object('state',coalesce(d.state,'WRITING'),'by',d.actor,'at',d.at,'words',d.words)
END AS proposal
FROM spec_revisions v LEFT JOIN spec_decisions d ON d.id=(
  SELECT max(id) FROM spec_decisions WHERE spec_rev_id=v.id
);

-- An answer is another row. It never changes the question.
CREATE TABLE task_questions (
  id INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  answer_to INTEGER UNIQUE,
  words TEXT NOT NULL,
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE(task_id,id),
  FOREIGN KEY(task_id,answer_to) REFERENCES task_questions(task_id,id)
);
CREATE TRIGGER task_questions_no_UPDATE BEFORE UPDATE ON task_questions
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER task_questions_no_DELETE BEFORE DELETE ON task_questions
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE VIEW questions AS
SELECT q.id,q.task_id,q.words AS text,q.actor,q.at,a.words AS answer,a.at AS answered_at
FROM task_questions q LEFT JOIN task_questions a ON a.answer_to=q.id
WHERE q.answer_to IS NULL;

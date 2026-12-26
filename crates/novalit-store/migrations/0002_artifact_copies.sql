CREATE TABLE artifact_copies (
  task_id        TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  artifact_hash  TEXT NOT NULL CHECK (length(artifact_hash) = 64 AND artifact_hash NOT GLOB '*[^0-9a-f]*'),
  content        TEXT NOT NULL CHECK (
                   typeof(content) = 'text'
                   AND length(CAST(content AS BLOB)) <= 262144
                   AND instr(CAST(content AS BLOB), x'00') = 0
                 ),
  created_at     TEXT NOT NULL
);

CREATE INDEX events_submissions ON events(project_id, entity_key, id)
  WHERE type = 'task.artifact_submitted';

CREATE TRIGGER artifact_copies_binding BEFORE INSERT ON artifact_copies
WHEN NOT EXISTS (
  SELECT 1 FROM tasks t
  WHERE t.id = NEW.task_id AND t.project_id = NEW.project_id AND t.artifact_hash = NEW.artifact_hash
)
BEGIN SELECT RAISE(ABORT, 'artifact copy binding'); END;

CREATE TRIGGER artifact_copies_no_UPDATE BEFORE UPDATE ON artifact_copies
BEGIN SELECT RAISE(ABORT, 'immutable'); END;

CREATE TRIGGER artifact_copies_no_DELETE BEFORE DELETE ON artifact_copies
WHEN EXISTS (SELECT 1 FROM tasks t WHERE t.id = OLD.task_id AND t.artifact_hash = OLD.artifact_hash)
BEGIN SELECT RAISE(ABORT, 'immutable'); END;

CREATE TRIGGER artifact_copies_unbound AFTER UPDATE OF artifact_hash ON tasks
WHEN OLD.artifact_hash IS NOT NEW.artifact_hash
BEGIN DELETE FROM artifact_copies WHERE task_id = NEW.id; END;

CREATE TRIGGER finished_task_binding BEFORE UPDATE OF artifact_hash ON tasks
WHEN OLD.state IN ('DELIVERED','REJECTED','CANCELED') AND NEW.artifact_hash IS NOT OLD.artifact_hash
BEGIN SELECT RAISE(ABORT, 'immutable'); END;

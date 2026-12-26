-- Steps and flags. It only adds: no old table is rebuilt and no old row changes.
CREATE TABLE flows (
  id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version >= 1),
  body_json TEXT NOT NULL CHECK (json_valid(body_json) AND json_type(body_json,'$.steps') IS 'object'),
  body_hash TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (project_id, version)
);
CREATE TRIGGER flows_no_UPDATE BEFORE UPDATE ON flows BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER flows_no_DELETE BEFORE DELETE ON flows BEGIN SELECT RAISE(ABORT,'immutable'); END;

ALTER TABLE tasks ADD COLUMN flow_id TEXT REFERENCES flows(id) ON DELETE RESTRICT;
ALTER TABLE tasks ADD COLUMN step TEXT CHECK ((flow_id IS NULL) = (step IS NULL));
ALTER TABLE tasks ADD COLUMN step_tries_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(step_tries_json));
-- NULL: nobody looked. []: somebody looked and found nothing.
ALTER TABLE tasks ADD COLUMN flags_json TEXT CHECK (flags_json IS NULL OR (json_valid(flags_json) AND json_type(flags_json)='array'));
CREATE TRIGGER flags_unbound AFTER UPDATE OF artifact_hash,spec_rev_id ON tasks
WHEN NEW.artifact_hash IS NOT OLD.artifact_hash OR NEW.spec_rev_id IS NOT OLD.spec_rev_id
BEGIN UPDATE tasks SET flags_json=NULL WHERE id=NEW.id; END;

CREATE TABLE task_steps (
  id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT, step TEXT NOT NULL, try INTEGER NOT NULL CHECK (try >= 1),
  taken_by TEXT NOT NULL, lease_token TEXT NOT NULL UNIQUE, taken_at TEXT NOT NULL, until TEXT NOT NULL,
  progress TEXT CHECK (length(progress) <= 200), progress_at TEXT,
  ended_at TEXT, answer TEXT, note TEXT CHECK (length(note) <= 4000), CHECK ((ended_at IS NULL) = (answer IS NULL))
);
CREATE UNIQUE INDEX one_holder ON task_steps(task_id) WHERE ended_at IS NULL;
CREATE INDEX steps_page ON task_steps(task_id, id);
CREATE TRIGGER steps_ended BEFORE UPDATE ON task_steps WHEN OLD.ended_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER steps_no_DELETE BEFORE DELETE ON task_steps BEGIN SELECT RAISE(ABORT,'immutable'); END;

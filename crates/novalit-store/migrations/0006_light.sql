CREATE TABLE result_light (
  result_id TEXT PRIMARY KEY NOT NULL REFERENCES attestations(id),
  kind TEXT NOT NULL CHECK(kind IN ('text','image/png','image/jpeg','image/webp')),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND CASE kind WHEN 'text' THEN 262144 ELSE 524288 END),
  content BLOB NOT NULL CHECK(length(content)=size_bytes),
  created_at TEXT NOT NULL
);
CREATE TRIGGER result_light_no_UPDATE BEFORE UPDATE ON result_light
BEGIN SELECT RAISE(ABORT,'immutable'); END;
CREATE TRIGGER result_light_no_DELETE BEFORE DELETE ON result_light
BEGIN SELECT RAISE(ABORT,'immutable'); END;

CREATE INDEX questions_by_task ON task_questions(task_id,answer_to) WHERE answer_to IS NULL;

CREATE VIEW light_metadata AS
SELECT result_id,json_object('kind',kind,'sha256',sha256,'size_bytes',size_bytes) AS info
FROM result_light;

-- Keep the original CHECK constraints and immutable history.
CREATE VIEW current_tasks AS
SELECT t.*,
 CASE WHEN state IN ('DRAFT','READY','DISPATCHED','IN_PROGRESS','SUBMITTED','EVALUATING')
      THEN 'OPEN' ELSE state END AS public_state,
 state='IN_PROGRESS' AND (artifact_hash IS NOT NULL OR EXISTS (
   SELECT 1 FROM attention_items WHERE task_id=t.id AND decision='REQUEST_REVISION'
 )) AS needs_new_work,
 CASE WHEN artifact_hash IS NOT NULL THEN
   (SELECT actor FROM events WHERE project_id=t.project_id AND entity_key=t.task_key
    AND type='task.artifact_submitted' ORDER BY id DESC LIMIT 1)
 END AS submitted_by
FROM tasks t;
CREATE VIEW current_criteria AS
SELECT c.*, CASE kind WHEN 'HUMAN' THEN 'HUMAN' ELSE 'PROOF' END AS public_kind FROM criteria c;

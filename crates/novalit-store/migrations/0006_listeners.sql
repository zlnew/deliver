DROP TABLE webhook_outbox;
DROP TABLE webhooks;

CREATE TABLE listeners (
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  events TEXT NOT NULL,
  place TEXT NOT NULL,
  heard TEXT REFERENCES events(id),
  pending TEXT REFERENCES events(id),
  lease TEXT NOT NULL,
  expires INTEGER NOT NULL,
  since TEXT NOT NULL,
  trying INTEGER NOT NULL DEFAULT 0,
  stopped INTEGER NOT NULL DEFAULT 0,
  hourly_limit INTEGER NOT NULL,
  calls TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (project_id, name)
);

CREATE TABLE lost_pulses (
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(id),
  at TEXT NOT NULL,
  why TEXT NOT NULL,
  again INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, name, event_id),
  FOREIGN KEY (project_id, name) REFERENCES listeners(project_id, name) ON DELETE CASCADE
);

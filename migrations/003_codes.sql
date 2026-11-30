-- Codes are the public addresses, like pb016. A code holds many sessions, one
-- deck each, and shows at most one of them: the active one.
--
-- Columns are renamed rather than tables rebuilt: with foreign keys on, dropping
-- sessions would cascade into items and questions. RENAME COLUMN also rewrites
-- the references in those tables. An existing session keeps its slug as its id,
-- and becomes the active session of a code with that same slug.

CREATE TABLE codes (
  id         INTEGER PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

ALTER TABLE sessions RENAME COLUMN slug TO id;
ALTER TABLE items RENAME COLUMN session_slug TO session_id;
ALTER TABLE questions RENAME COLUMN session_slug TO session_id;

-- NULL only for a moment below. A code with sessions can't be deleted by accident.
ALTER TABLE sessions ADD COLUMN code_id INTEGER REFERENCES codes(id);
ALTER TABLE sessions ADD COLUMN active INTEGER NOT NULL DEFAULT 0;

INSERT INTO codes (slug, created_at) SELECT id, created_at FROM sessions;
UPDATE sessions SET code_id = (SELECT c.id FROM codes c WHERE c.slug = sessions.id), active = 1;

CREATE INDEX sessions_code ON sessions(code_id);
CREATE UNIQUE INDEX sessions_one_active ON sessions(code_id) WHERE active = 1;

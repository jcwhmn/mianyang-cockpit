-- mianyang-cockpit V1:records + labels(设计文档 §4;字段口径 = recorder v0.3 frontmatter)
CREATE TABLE records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT UNIQUE NOT NULL,
  session_hash TEXT NOT NULL,
  project TEXT NOT NULL,
  cwd TEXT,
  ts TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  tier TEXT NOT NULL,
  parent TEXT,
  turn TEXT,
  source TEXT,
  provider TEXT,
  model TEXT,
  stop_reason TEXT,
  tokens_in INTEGER,
  tokens_out INTEGER,
  tokens_json TEXT,
  cost REAL,
  thinking_level TEXT,
  tool_name TEXT,
  tool_call_id TEXT,
  is_error INTEGER,
  images INTEGER,
  chars INTEGER,
  content_hash TEXT,
  extra_json TEXT,
  body TEXT NOT NULL
);
CREATE INDEX idx_records_project_ts ON records(project, ts);
CREATE INDEX idx_records_session_seq ON records(session_hash, seq);

CREATE TABLE labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE record_labels (
  record_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES labels(id),
  PRIMARY KEY (record_id, label_id)
);

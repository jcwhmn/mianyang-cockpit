-- V3(MIANYANG-20):pi session JSONL 数据源 + 分层表 + 大块 blobs + 三路时间线。
-- 旧 records 表保留并作为 cockpit 查询投影;旧 md 历史不迁移、不删除。
ALTER TABLE records ADD COLUMN ticket TEXT;
ALTER TABLE records ADD COLUMN blob_id INTEGER;
CREATE INDEX idx_records_ticket ON records(ticket);

CREATE TABLE ingest_offsets (
  source_file TEXT PRIMARY KEY,
  offset INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL,
  project TEXT NOT NULL,
  cwd TEXT,
  ticket TEXT,
  started_at TEXT,
  updated_at TEXT
);
CREATE INDEX idx_sessions_ticket ON sessions(ticket);
CREATE INDEX idx_sessions_project ON sessions(project);

CREATE TABLE session_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  entry_id TEXT,
  parent_id TEXT,
  role TEXT NOT NULL,
  ts TEXT NOT NULL,
  model TEXT,
  provider TEXT,
  stop_reason TEXT,
  tool_name TEXT,
  tool_call_id TEXT,
  is_error INTEGER,
  chars INTEGER,
  turn_key TEXT
);
CREATE INDEX idx_session_messages_session ON session_messages(session_id, seq);

CREATE TABLE session_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_row_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT,
  tool_name TEXT,
  call_id TEXT,
  arguments_json TEXT,
  mime TEXT,
  chars INTEGER,
  blob_id INTEGER
);
CREATE INDEX idx_session_blocks_message ON session_blocks(message_row_id);

CREATE TABLE tool_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  message_row_id INTEGER,
  call_id TEXT,
  name TEXT,
  arguments_json TEXT,
  result_row_id INTEGER,
  is_error INTEGER,
  result_chars INTEGER,
  blob_id INTEGER
);
CREATE INDEX idx_tool_calls_call ON tool_calls(call_id);
CREATE INDEX idx_tool_calls_session ON tool_calls(session_id);

CREATE TABLE session_usage (
  message_row_id INTEGER PRIMARY KEY,
  input INTEGER,
  output INTEGER,
  cache_read INTEGER,
  cache_write INTEGER,
  reasoning INTEGER,
  total_tokens INTEGER,
  cost_json TEXT,
  cost_total REAL
);

CREATE TABLE large_blobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  mime TEXT,
  chars INTEGER,
  body TEXT NOT NULL
);

CREATE TABLE flow_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_file TEXT NOT NULL,
  source_offset INTEGER NOT NULL,
  at TEXT,
  ticket TEXT,
  action TEXT,
  tier TEXT,
  key TEXT,
  ms INTEGER,
  result TEXT,
  revert TEXT,
  raw_json TEXT,
  UNIQUE(source_file, source_offset)
);
CREATE INDEX idx_flow_actions_ticket ON flow_actions(ticket);

CREATE TABLE qa_runs (
  ticket TEXT NOT NULL,
  run TEXT NOT NULL,
  head_sha TEXT,
  rework INTEGER,
  verdict TEXT,
  build_ms INTEGER,
  e2e_ms INTEGER,
  env INTEGER,
  failures_json TEXT,
  raw_json TEXT,
  ts TEXT,
  PRIMARY KEY (ticket, run)
);

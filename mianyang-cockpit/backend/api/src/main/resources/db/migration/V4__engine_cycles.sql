-- V4(MIANYANG-35):boss 周期日志 cycle.jsonl 摄取表;整行原文超阈值时入 large_blobs(blob_id)。
CREATE TABLE engine_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_file TEXT NOT NULL,
  source_offset INTEGER NOT NULL,
  project TEXT,
  ts TEXT,
  ms INTEGER,
  tickets INTEGER,
  board INTEGER,
  backlog INTEGER,
  findings_total INTEGER,
  findings_by_substate_json TEXT,
  executed_json TEXT,
  planned INTEGER,
  cards_json TEXT,
  receipts_json TEXT,
  signals_json TEXT,
  woken_json TEXT,
  warnings_json TEXT,
  raw_json TEXT,
  blob_id INTEGER,
  UNIQUE(source_file, source_offset)
);
CREATE INDEX idx_engine_cycles_ts ON engine_cycles(ts);

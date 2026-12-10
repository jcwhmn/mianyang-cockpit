-- V2:全文搜索索引(ADR-004)。本文件是 ADR-001 声明的唯一已知方言点(FT5 + trigram);
-- pg 迁移时整份重写为 tsvector,v2+ 其它迁移保持双库兼容。
-- 外部内容表:不复制正文,highlight/snippet 回读 records.body;wire 不入索引(设计文档 §3)。
CREATE VIRTUAL TABLE records_fts USING fts5(
  body,
  content='records',
  content_rowid='id',
  tokenize='trigram'
);

-- 存量回填(迁移时一次性)。
INSERT INTO records_fts (rowid, body) SELECT id, body FROM records WHERE role <> 'wire';

-- 同事务维护:摄取插入即入索引,删除记录时清索引(测试/将来清理都靠它)。
CREATE TRIGGER records_fts_ai AFTER INSERT ON records WHEN new.role <> 'wire' BEGIN
  INSERT INTO records_fts (rowid, body) VALUES (new.id, new.body);
END;

CREATE TRIGGER records_fts_ad AFTER DELETE ON records WHEN old.role <> 'wire' BEGIN
  INSERT INTO records_fts (records_fts, rowid, body) VALUES ('delete', old.id, old.body);
END;

CREATE TRIGGER records_fts_au AFTER UPDATE ON records BEGIN
  INSERT INTO records_fts (records_fts, rowid, body) SELECT 'delete', old.id, old.body WHERE old.role <> 'wire';
  INSERT INTO records_fts (rowid, body) SELECT new.id, new.body WHERE new.role <> 'wire';
END;
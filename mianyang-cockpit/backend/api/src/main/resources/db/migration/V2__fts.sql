-- V2:全文搜索索引(MIANYANG-63:sqlite FTS5/trigram → PG pg_trgm)。
-- PG 默认分词器不切中文,tsvector 不可用;pg_trgm 的 gin 索引加速 LIKE 子串匹配,
-- 行为与原 trigram 方案一致(子串匹配、两字词可用);wire 不入索引(查询侧 role <> 'wire' 过滤)。
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX idx_records_body_trgm ON records USING gin (body gin_trgm_ops);

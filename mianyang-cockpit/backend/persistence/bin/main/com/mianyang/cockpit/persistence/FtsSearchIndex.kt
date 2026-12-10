package com.mianyang.cockpit.persistence

import com.mianyang.cockpit.domain.SearchHit
import com.mianyang.cockpit.domain.SearchIndex
import com.mianyang.cockpit.domain.SearchQuery
import com.mianyang.cockpit.domain.SearchResults
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

/**
 * FTS5(trigram)搜索实现(ADR-004)。唯一实现,调用方只认 domain 的 SearchIndex。
 * trigram 需要 ≥3 字符才建索引,中文两字词很常见 → 短查询退化为 LIKE(ANSI,pg 也这么写)。
 */
@Repository
class FtsSearchIndex(private val jdbc: JdbcTemplate) : SearchIndex {
    override fun search(q: SearchQuery): SearchResults {
        val needle = q.q.trim()
        if (needle.isEmpty()) return SearchResults(q.q, 0, emptyList())
        val filters = mutableListOf<String>()
        val filterArgs = mutableListOf<Any>()
        q.project?.let { filters += "r.project = ?"; filterArgs += it }
        q.role?.let { filters += "r.role = ?"; filterArgs += it }
        q.isError?.let { filters += "r.is_error = ?"; filterArgs += if (it) 1 else 0 }
        q.from?.let { filters += "substr(r.ts, 1, 10) >= ?"; filterArgs += it }
        q.to?.let { filters += "substr(r.ts, 1, 10) <= ?"; filterArgs += it }
        q.label?.let {
            filters += "EXISTS (SELECT 1 FROM record_labels rl JOIN labels l ON l.id = rl.label_id " +
                "WHERE rl.record_id = r.id AND l.name = ?)"
            filterArgs += it
        }
        val extra = if (filters.isEmpty()) "" else " AND " + filters.joinToString(" AND ")

        val fts = needle.length >= 3
        val source = if (fts) {
            "FROM records_fts JOIN records r ON r.id = records_fts.rowid WHERE records_fts MATCH ?$extra"
        } else {
            "FROM records r WHERE r.role <> 'wire' AND r.body LIKE ? ESCAPE '\\'$extra"
        }
        val args = mutableListOf<Any>(if (fts) phrase(needle) else like(needle))
        args.addAll(filterArgs)

        val total = jdbc.queryForObject("SELECT count(*) $source", Long::class.java, *args.toTypedArray())!!
        val limit = q.limit.coerceIn(1, 500)
        val snippetExpr = if (fts) {
            "snippet(records_fts, 0, '<mark>', '</mark>', '…', 24) AS snippet"
        } else {
            "r.body AS snippet" // LIKE 回退:原文里没有标记,下面按关键词裁一段
        }
        val hits = jdbc.query(
            "SELECT r.id, r.ts, r.role, r.session_hash, r.project, r.turn, r.file_name, r.tool_name, r.is_error, " +
                "$snippetExpr $source ORDER BY r.ts DESC, r.id DESC LIMIT $limit",
            { rs, _ ->
                val raw = rs.getString("snippet") ?: ""
                SearchHit(
                    recordId = rs.getLong("id"),
                    ts = rs.getString("ts"),
                    role = rs.getString("role"),
                    sessionHash = rs.getString("session_hash"),
                    project = rs.getString("project"),
                    turnKey = com.mianyang.cockpit.domain.TimelineAssembler.turnKey(
                        rs.getString("role"), rs.getString("turn"), rs.getString("file_name"),
                    ),
                    toolName = rs.getString("tool_name"),
                    isError = rs.getInt("is_error").takeUnless { rs.wasNull() }?.let { it != 0 },
                    snippet = if (fts) raw else excerpt(raw, needle),
                    labels = emptyList(),
                )
            },
            *args.toTypedArray(),
        )
        val labels = RecordRepository.labelsFor(jdbc, hits.map { it.recordId })
        return SearchResults(q.q, total, hits.map { it.copy(labels = labels[it.recordId].orEmpty()) })
    }

    /** LIKE 回退命中:取关键词前后各一小段,避免把整段工具输出塞进响应。 */
    private fun excerpt(body: String, needle: String, pad: Int = 120): String {
        val at = body.indexOf(needle, ignoreCase = true)
        if (at < 0) return body.take(pad * 2) + if (body.length > pad * 2) "…" else ""
        val start = (at - pad).coerceAtLeast(0)
        val end = (at + needle.length + pad).coerceAtMost(body.length)
        return (if (start > 0) "…" else "") + body.substring(start, end) + if (end < body.length) "…" else ""
    }

    /** FTS5 查询串:整句当短语,引号内 `"` 需翻倍;不解释 AND/OR/NEAR。 */
    private fun phrase(s: String) = "\"" + s.replace("\"", "\"\"") + "\""

    private fun like(s: String) =
        "%" + s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
}
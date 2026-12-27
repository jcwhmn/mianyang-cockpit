package com.mianyang.cockpit.persistence

import com.mianyang.cockpit.domain.SearchHit
import com.mianyang.cockpit.domain.SearchIndex
import com.mianyang.cockpit.domain.SearchQuery
import com.mianyang.cockpit.domain.SearchResults
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

/**
 * PG pg_trgm 搜索实现(MIANYANG-63,ADR-004 的 PG 版)。
 * 原理:body 上建 gin_trgm_ops 索引加速 LIKE 子串匹配 —— 与 sqlite 时代 trigram 行为一致
 * (子串命中、中文两字词可用);PG 默认分词器不切中文,tsvector 不可用,故不用。
 * snippet 由本类裁段并打 <mark>(原 FTS5 snippet() 的替代)。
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

        val source = "FROM records r WHERE r.role <> 'wire' AND r.body LIKE ? ESCAPE '\\'$extra"
        val args = mutableListOf<Any>(like(needle))
        args.addAll(filterArgs)

        val total = jdbc.queryForObject("SELECT count(*) $source", Long::class.java, *args.toTypedArray())!!
        val limit = q.limit.coerceIn(1, 500)
        val hits = jdbc.query(
            "SELECT r.id, r.ts, r.role, r.session_hash, r.project, r.turn, r.file_name, r.tool_name, r.is_error, " +
                "r.body AS snippet $source ORDER BY r.ts DESC, r.id DESC LIMIT $limit",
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
                    snippet = markedExcerpt(raw, needle),
                    labels = emptyList(),
                )
            },
            *args.toTypedArray(),
        )
        val labels = RecordRepository.labelsFor(jdbc, hits.map { it.recordId })
        return SearchResults(q.q, total, hits.map { it.copy(labels = labels[it.recordId].orEmpty()) })
    }

    /** 命中裁段(关键词前后各 ~120 字),段内命中处打 <mark>;找不到原词(如大小写差异)就整段返回。 */
    private fun markedExcerpt(body: String, needle: String, pad: Int = 120): String {
        val at = body.indexOf(needle, ignoreCase = true)
        if (at < 0) return body.take(pad * 2) + if (body.length > pad * 2) "…" else ""
        val start = (at - pad).coerceAtLeast(0)
        val end = (at + needle.length + pad).coerceAtMost(body.length)
        val seg = body.substring(start, end)
        val marked = Regex(Regex.escape(needle), RegexOption.IGNORE_CASE).replace(seg) { "<mark>${it.value}</mark>" }
        return (if (start > 0) "…" else "") + marked + if (end < body.length) "…" else ""
    }

    private fun like(s: String) =
        "%" + s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
}

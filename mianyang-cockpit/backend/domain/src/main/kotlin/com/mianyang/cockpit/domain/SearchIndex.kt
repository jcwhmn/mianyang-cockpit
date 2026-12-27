package com.mianyang.cockpit.domain

/**
 * 全文搜索(ADR-004 / ADR-001 翻案):domain 只声明契约,唯一实现是 pg_trgm LIKE(persistence)。
 * pg 迁移时换 tsvector 实现,调用方不动。
 */
interface SearchIndex {
    fun search(q: SearchQuery): SearchResults
}

/** q 必填;其余是可组合过滤(需求文档 §L1)。时间用 YYYY-MM-DD 比较。 */
data class SearchQuery(
    val q: String,
    val project: String? = null,
    val role: String? = null,
    val isError: Boolean? = null,
    val label: String? = null,
    val from: String? = null,
    val to: String? = null,
    val limit: Int = 200,
)

/** snippet 里命中片段用 `<mark>` 包裹(前端按标记渲染,不注入 HTML)。 */
data class SearchHit(
    val recordId: Long,
    val ts: String,
    val role: String,
    val sessionHash: String,
    val project: String,
    val turnKey: String,
    val toolName: String?,
    val isError: Boolean?,
    val snippet: String,
    val labels: List<String> = emptyList(),
)

/** hits 按 ts 倒序;total 是过滤后的命中总数(可能大于返回条数)。 */
data class SearchResults(val query: String, val total: Long, val hits: List<SearchHit>)
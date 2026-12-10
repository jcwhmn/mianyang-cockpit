package com.mianyang.cockpit.api

import com.mianyang.cockpit.domain.SearchHit
import com.mianyang.cockpit.domain.SearchIndex
import com.mianyang.cockpit.domain.SearchQuery
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** W4:全文搜索 + 过滤(设计文档 §3:sessionHash → turn 两级分组)。 */
@RestController
class SearchController(private val index: SearchIndex) {
    @GetMapping("/api/search")
    fun search(
        @RequestParam q: String,
        @RequestParam(required = false) project: String?,
        @RequestParam(required = false) role: String?,
        @RequestParam(required = false) isError: Boolean?,
        @RequestParam(required = false) label: String?,
        @RequestParam(required = false) from: String?,
        @RequestParam(required = false) to: String?,
        @RequestParam(defaultValue = "200") limit: Int,
    ): SearchResponse {
        val result = index.search(
            SearchQuery(
                q = q, project = project, role = role, isError = isError,
                label = label, from = from, to = to, limit = limit,
            ),
        )
        // hits 已按 ts 倒序 → LinkedHashMap 保住「最近的会话/turn 在前」
        val sessions = result.hits
            .groupBy { it.sessionHash }
            .map { (hash, hits) ->
                SearchSession(
                    sessionHash = hash,
                    project = hits.first().project,
                    turns = hits.groupBy { it.turnKey }
                        .map { (turnKey, turnHits) -> SearchTurn(turnKey, turnHits.map { it.view() }) },
                )
            }
        return SearchResponse(result.query, result.total, sessions)
    }

    private fun SearchHit.view() = SearchHitView(
        recordId = recordId, ts = ts, role = role, toolName = toolName, error = isError,
        snippet = snippet, labels = labels,
    )
}

data class SearchHitView(
    val recordId: Long,
    val ts: String,
    val role: String,
    val toolName: String?,
    val error: Boolean?, // 同 RecordDetail:JSON 键避开 isError 的序列化改名
    val snippet: String,
    val labels: List<String>,
)

data class SearchTurn(val turnKey: String, val hits: List<SearchHitView>)

data class SearchSession(val sessionHash: String, val project: String, val turns: List<SearchTurn>)

data class SearchResponse(val query: String, val total: Long, val sessions: List<SearchSession>)
package com.mianyang.cockpit.persistence

import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

/** 统计口径见设计文档 §4;SQL 用 CASE WHEN(不用 SUM(bool) —— sqlite 方言,ADR-001)。 */
data class StatsDay(
    val day: String,
    val project: String,
    val cost: Double,
    val tokens: Long,
    val turns: Long,
    val toolCalls: Long,
    val errRate: Double,
)

data class StatsModel(val project: String, val model: String, val cost: Double, val tokens: Long, val turns: Long)

@Repository
class StatsRepository(private val jdbc: JdbcTemplate) {
    fun days(from: String?, to: String?): List<StatsDay> {
        val conds = dateConditions(from, to)
        val where = if (conds.isEmpty()) "" else "WHERE $conds"
        return jdbc.query(
            """
            SELECT substr(ts, 1, 10) AS day, project,
                   COALESCE(SUM(cost), 0) AS cost,
                   COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS tokens,
                   SUM(CASE WHEN role = 'out' THEN 1 ELSE 0 END) AS turns,
                   SUM(CASE WHEN role = 'tool' THEN 1 ELSE 0 END) AS tool_calls,
                   CASE WHEN SUM(CASE WHEN role = 'tool' THEN 1 ELSE 0 END) = 0 THEN 0
                        ELSE 1.0 * SUM(CASE WHEN role = 'tool' AND is_error = 1 THEN 1 ELSE 0 END)
                             / SUM(CASE WHEN role = 'tool' THEN 1 ELSE 0 END) END AS err_rate
            FROM records $where
            GROUP BY day, project ORDER BY day, project
            """.trimIndent(),
            { rs, _ ->
                StatsDay(
                    day = rs.getString("day"),
                    project = rs.getString("project"),
                    cost = rs.getDouble("cost"),
                    tokens = rs.getLong("tokens"),
                    turns = rs.getLong("turns"),
                    toolCalls = rs.getLong("tool_calls"),
                    errRate = rs.getDouble("err_rate"),
                )
            },
            *dateArgs(from, to),
        )
    }

    /** 模型分布:只看 role='out'(吃预算的就是这些轮)。 */
    fun models(from: String?, to: String?): List<StatsModel> {
        val conds = dateConditions(from, to)
        val where = if (conds.isEmpty()) "" else "AND $conds"
        return jdbc.query(
            """
            SELECT project, model,
                   COALESCE(SUM(cost), 0) AS cost,
                   COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS tokens,
                   COUNT(*) AS turns
            FROM records WHERE role = 'out' AND model IS NOT NULL $where
            GROUP BY project, model ORDER BY cost DESC
            """.trimIndent(),
            { rs, _ ->
                StatsModel(
                    project = rs.getString("project"),
                    model = rs.getString("model"),
                    cost = rs.getDouble("cost"),
                    tokens = rs.getLong("tokens"),
                    turns = rs.getLong("turns"),
                )
            },
            *dateArgs(from, to),
        )
    }

    private fun dateConditions(from: String?, to: String?): String =
        listOfNotNull(
            from?.let { "substr(ts, 1, 10) >= ?" },
            to?.let { "substr(ts, 1, 10) <= ?" },
        ).joinToString(" AND ")

    private fun dateArgs(from: String?, to: String?) =
        listOfNotNull(from, to).toTypedArray()
}
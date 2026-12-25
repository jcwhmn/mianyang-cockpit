package com.mianyang.cockpit.persistence

import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

data class SessionRow(
    val sessionId: String,
    val sessionHash: String,
    val project: String,
    val cwd: String?,
    val ticket: String?,
    val startedAt: String?,
    val updatedAt: String?,
)

data class TicketSession(
    val sessionId: String,
    val sessionHash: String,
    val project: String,
    val startedAt: String?,
    val endedAt: String?,
    val turns: Long,
    val cost: Double,
    val models: List<String>,
)

data class FlowActionRow(
    val at: String?,
    val ticket: String?,
    val action: String?,
    val tier: String?,
    val key: String?,
    val ms: Long?,
    val result: String?,
    val revert: String?,
)

data class QaRunRow(
    val ticket: String,
    val run: String,
    val headSha: String?,
    val rework: Boolean,
    val verdict: String?,
    val buildMs: Long?,
    val e2eMs: Long?,
    val env: Boolean,
    val failuresJson: String?,
    val ts: String?,
)

/** 分层 session / 三路时间线数据读写(MIANYANG-20)。SQL 保持 ANSI 风格。 */
@Repository
class SessionRepository(private val jdbc: JdbcTemplate) {
    fun findSession(sessionId: String): SessionRow? =
        jdbc.query(
            "SELECT * FROM sessions WHERE session_id = ?",
            { rs, _ ->
                SessionRow(
                    sessionId = rs.getString("session_id"), sessionHash = rs.getString("session_hash"),
                    project = rs.getString("project"), cwd = rs.getString("cwd"),
                    ticket = rs.getString("ticket"), startedAt = rs.getString("started_at"),
                    updatedAt = rs.getString("updated_at"),
                )
            }, sessionId,
        ).firstOrNull()

    fun offsetOf(file: String): Long =
        jdbc.query("SELECT offset FROM ingest_offsets WHERE source_file = ?", { rs, _ -> rs.getLong(1) }, file)
            .firstOrNull() ?: 0L

    fun setOffset(file: String, offset: Long, now: String) {
        if (offsetOf(file) == 0L && !existsOffset(file)) {
            jdbc.update("INSERT INTO ingest_offsets (source_file, offset, updated_at) VALUES (?,?,?)", file, offset, now)
        } else {
            jdbc.update("UPDATE ingest_offsets SET offset = ?, updated_at = ? WHERE source_file = ?", offset, now, file)
        }
    }

    private fun existsOffset(file: String): Boolean =
        jdbc.queryForObject("SELECT count(*) FROM ingest_offsets WHERE source_file = ?", Long::class.java, file)!! > 0

    fun upsertSession(row: SessionRow) {
        val exists = jdbc.queryForObject(
            "SELECT count(*) FROM sessions WHERE session_id = ?", Long::class.java, row.sessionId,
        )!! > 0
        if (exists) {
            jdbc.update(
                "UPDATE sessions SET session_hash=?, project=?, cwd=?, ticket=?, started_at=COALESCE(started_at, ?), updated_at=? WHERE session_id=?",
                row.sessionHash, row.project, row.cwd, row.ticket, row.startedAt, row.updatedAt, row.sessionId,
            )
        } else {
            jdbc.update(
                """INSERT INTO sessions (session_id, session_hash, project, cwd, ticket, started_at, updated_at)
                   VALUES (?,?,?,?,?,?,?)""",
                row.sessionId, row.sessionHash, row.project, row.cwd, row.ticket, row.startedAt, row.updatedAt,
            )
        }
    }

    fun insertBlob(kind: String, mime: String?, chars: Int, body: String): Long {
        jdbc.update("INSERT INTO large_blobs (kind, mime, chars, body) VALUES (?,?,?,?)", kind, mime, chars, body)
        return jdbc.queryForObject("SELECT last_insert_rowid()", Long::class.java)!!
    }

    fun blobBody(id: Long): String? =
        jdbc.query("SELECT body FROM large_blobs WHERE id = ?", { rs, _ -> rs.getString(1) }, id).firstOrNull()

    fun insertMessage(
        sessionId: String, seq: Long, entryId: String?, parentId: String?, role: String, ts: String,
        model: String?, provider: String?, stopReason: String?, toolName: String?, toolCallId: String?,
        isError: Boolean?, chars: Long?, turnKey: String?,
    ): Long {
        jdbc.update(
            """INSERT INTO session_messages (session_id, seq, entry_id, parent_id, role, ts, model, provider,
               stop_reason, tool_name, tool_call_id, is_error, chars, turn_key)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            sessionId, seq, entryId, parentId, role, ts, model, provider, stopReason, toolName, toolCallId,
            isError?.let { if (it) 1 else 0 }, chars, turnKey,
        )
        return jdbc.queryForObject("SELECT last_insert_rowid()", Long::class.java)!!
    }

    fun insertBlock(
        messageRowId: Long, idx: Int, kind: String, text: String?, toolName: String?, callId: String?,
        argumentsJson: String?, mime: String?, chars: Int?, blobId: Long?,
    ) {
        jdbc.update(
            """INSERT INTO session_blocks (message_row_id, idx, kind, text, tool_name, call_id, arguments_json,
               mime, chars, blob_id) VALUES (?,?,?,?,?,?,?,?,?,?)""",
            messageRowId, idx, kind, text, toolName, callId, argumentsJson, mime, chars, blobId,
        )
    }

    fun insertToolCall(sessionId: String, messageRowId: Long, callId: String?, name: String?, argumentsJson: String?) {
        jdbc.update(
            "INSERT INTO tool_calls (session_id, message_row_id, call_id, name, arguments_json) VALUES (?,?,?,?,?)",
            sessionId, messageRowId, callId, name, argumentsJson,
        )
    }

    fun completeToolCall(callId: String?, resultRowId: Long, isError: Boolean?, resultChars: Long?, blobId: Long?) {
        if (callId == null) return
        jdbc.update(
            """UPDATE tool_calls SET result_row_id=?, is_error=?, result_chars=?, blob_id=?
               WHERE id = (SELECT id FROM tool_calls WHERE call_id = ? AND result_row_id IS NULL ORDER BY id DESC LIMIT 1)""",
            resultRowId, isError?.let { if (it) 1 else 0 }, resultChars, blobId, callId,
        )
    }

    fun insertUsage(
        messageRowId: Long, input: Long?, output: Long?, cacheRead: Long?, cacheWrite: Long?, reasoning: Long?,
        totalTokens: Long?, costJson: String?, costTotal: Double?,
    ) {
        val exists = jdbc.queryForObject(
            "SELECT count(*) FROM session_usage WHERE message_row_id = ?", Long::class.java, messageRowId,
        )!! > 0
        if (exists) {
            jdbc.update(
                """UPDATE session_usage SET input=?, output=?, cache_read=?, cache_write=?, reasoning=?,
                   total_tokens=?, cost_json=?, cost_total=? WHERE message_row_id=?""",
                input, output, cacheRead, cacheWrite, reasoning, totalTokens, costJson, costTotal, messageRowId,
            )
        } else {
            jdbc.update(
                """INSERT INTO session_usage (message_row_id, input, output, cache_read, cache_write,
                   reasoning, total_tokens, cost_json, cost_total) VALUES (?,?,?,?,?,?,?,?,?)""",
                messageRowId, input, output, cacheRead, cacheWrite, reasoning, totalTokens, costJson, costTotal,
            )
        }
    }

    fun insertFlowAction(
        sourceFile: String, sourceOffset: Long, at: String?, ticket: String?, action: String?, tier: String?,
        key: String?, ms: Long?, result: String?, revert: String?, rawJson: String,
    ): Boolean {
        val exists = jdbc.queryForObject(
            "SELECT count(*) FROM flow_actions WHERE source_file = ? AND source_offset = ?",
            Long::class.java, sourceFile, sourceOffset,
        )!! > 0
        if (exists) return false
        jdbc.update(
            """INSERT INTO flow_actions (source_file, source_offset, at, ticket, action, tier, key, ms, result,
               revert, raw_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            sourceFile, sourceOffset, at, ticket, action, tier, key, ms, result, revert, rawJson,
        )
        return true
    }

    fun insertQaRun(
        ticket: String, run: String, headSha: String?, rework: Boolean, verdict: String?, buildMs: Long?,
        e2eMs: Long?, env: Boolean, failuresJson: String?, rawJson: String, ts: String?,
    ): Boolean {
        val exists = jdbc.queryForObject(
            "SELECT count(*) FROM qa_runs WHERE ticket = ? AND run = ?", Long::class.java, ticket, run,
        )!! > 0
        if (exists) return false
        jdbc.update(
            """INSERT INTO qa_runs (ticket, run, head_sha, rework, verdict, build_ms, e2e_ms, env,
               failures_json, raw_json, ts) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            ticket, run, headSha, if (rework) 1 else 0, verdict, buildMs, e2eMs, if (env) 1 else 0,
            failuresJson, rawJson, ts,
        )
        return true
    }

    fun sessionsByTicket(ticket: String): List<TicketSession> {
        val hashes = jdbc.query(
            "SELECT session_hash FROM sessions WHERE ticket = ? ORDER BY started_at",
            { rs, _ -> rs.getString("session_hash") }, ticket,
        )
        if (hashes.isEmpty()) return emptyList()
        val placeholders = hashes.joinToString(",") { "?" }
        val models = jdbc.query(
            """SELECT session_hash, model FROM records WHERE session_hash IN ($placeholders)
               AND role = 'out' AND model IS NOT NULL GROUP BY session_hash, model ORDER BY session_hash, MIN(seq)""",
            { rs, _ -> rs.getString(1) to rs.getString(2) }, *hashes.toTypedArray(),
        ).groupBy({ it.first }, { it.second })
        return jdbc.query(
            """SELECT session_hash, MIN(ts) AS started_at, MAX(ts) AS ended_at,
                      SUM(CASE WHEN role = 'out' THEN 1 ELSE 0 END) AS turns, COALESCE(SUM(cost), 0) AS cost
               FROM records WHERE session_hash IN ($placeholders) GROUP BY session_hash""",
            { rs, _ ->
                val hash = rs.getString("session_hash")
                val id = jdbc.query(
                    "SELECT session_id, project FROM sessions WHERE session_hash = ? LIMIT 1",
                    { r2, _ -> r2.getString(1) to r2.getString(2) }, hash,
                ).firstOrNull()
                TicketSession(
                    sessionId = id?.first ?: hash,
                    sessionHash = hash,
                    project = id?.second ?: "",
                    startedAt = rs.getString("started_at"),
                    endedAt = rs.getString("ended_at"),
                    turns = rs.getLong("turns"),
                    cost = rs.getDouble("cost"),
                    models = models[hash].orEmpty(),
                )
            },
            *hashes.toTypedArray(),
        ).filter { it.startedAt != null }
    }

    fun ticketRecordRows(ticket: String): List<Map<String, Any?>> =
        jdbc.queryForList(
            """SELECT id, session_hash, ts, seq, role, tier, model, tool_name, tokens_in, tokens_out, cost,
                      chars, body, blob_id FROM records WHERE ticket = ? ORDER BY ts, seq""",
            ticket,
        )

    fun flowActionsByTicket(ticket: String): List<FlowActionRow> =
        jdbc.query(
            "SELECT * FROM flow_actions WHERE ticket = ? ORDER BY at", { rs, _ ->
                FlowActionRow(
                    at = rs.getString("at"), ticket = rs.getString("ticket"), action = rs.getString("action"),
                    tier = rs.getString("tier"), key = rs.getString("key"),
                    ms = rs.getLong("ms").takeUnless { rs.wasNull() }, result = rs.getString("result"),
                    revert = rs.getString("revert"),
                )
            }, ticket,
        )

    fun qaRunsByTicket(ticket: String): List<QaRunRow> =
        jdbc.query(
            "SELECT * FROM qa_runs WHERE ticket = ? ORDER BY ts, run", { rs, _ ->
                QaRunRow(
                    ticket = rs.getString("ticket"), run = rs.getString("run"), headSha = rs.getString("head_sha"),
                    rework = rs.getInt("rework") != 0, verdict = rs.getString("verdict"),
                    buildMs = rs.getLong("build_ms").takeUnless { rs.wasNull() },
                    e2eMs = rs.getLong("e2e_ms").takeUnless { rs.wasNull() },
                    env = rs.getInt("env") != 0, failuresJson = rs.getString("failures_json"),
                    ts = rs.getString("ts"),
                )
            }, ticket,
        )
}

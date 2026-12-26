package com.mianyang.cockpit.persistence

import com.mianyang.cockpit.domain.ParsedRecord
import com.mianyang.cockpit.domain.RecordRef
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.RowMapper
import org.springframework.stereotype.Repository

/** 项目/会话聚合行(SQL 全 ANSI 可迁移:不用 SUM(bool)、group_concat)。 */
data class ProjectSummary(
    val project: String,
    val sessions: Long,
    val records: Long,
    val lastTs: String?,
    val cost: Double,
)

data class SessionSummary(
    val sessionHash: String,
    val startedAt: String,
    val endedAt: String,
    val turns: Long,
    val cost: Double,
    val models: List<String>,
)

/** records 表读写。SQL 全 ANSI(ADR-001),不用方言函数。 */
@Repository
class RecordRepository(private val jdbc: JdbcTemplate) {
    fun existsByFileName(fileName: String): Boolean =
        jdbc.queryForObject("SELECT count(*) FROM records WHERE file_name = ?", Long::class.java, fileName)!! > 0

    fun insert(r: ParsedRecord, ticket: String? = null, blobId: Long? = null): Long {
        jdbc.update(
            """
            INSERT INTO records (file_name, session_hash, project, cwd, ts, seq, role, tier, parent, turn,
              source, provider, model, stop_reason, tokens_in, tokens_out, tokens_json, cost, thinking_level,
              tool_name, tool_call_id, is_error, images, chars, content_hash, extra_json, body, ticket, blob_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """.trimIndent(),
            r.fileName, r.sessionHash, r.project, r.cwd, r.ts, r.seq, r.role, r.tier, r.parent, r.turn,
            r.source, r.provider, r.model, r.stopReason, r.tokensIn, r.tokensOut, r.tokensJson, r.cost,
            r.thinkingLevel, r.toolName, r.toolCallId, r.isError?.let { if (it) 1 else 0 }, r.images, r.chars,
            r.contentHash, r.extraJson, r.body, ticket, blobId,
        )
        // PG 无 last_insert_rowid;file_name UNIQUE,回查即可
        return jdbc.queryForObject(
            "SELECT id FROM records WHERE file_name = ?", Long::class.java, r.fileName,
        )!!
    }

    fun hasSysContentHash(sessionHash: String, contentHash: String): Boolean =
        jdbc.queryForObject(
            "SELECT count(*) FROM records WHERE session_hash = ? AND role = 'sys' AND content_hash = ?",
            Long::class.java, sessionHash, contentHash,
        )!! > 0

    fun rawTextOf(id: Long): String? =
        jdbc.query(
            "SELECT COALESCE(b.body, r.body) AS txt FROM records r LEFT JOIN large_blobs b ON b.id = r.blob_id WHERE r.id = ?",
            { rs, _ -> rs.getString("txt") }, id,
        ).firstOrNull()

    fun maxSeqForSession(sessionHash: String): Long =
        jdbc.queryForObject("SELECT COALESCE(MAX(seq), -1) FROM records WHERE session_hash = ?", Long::class.java, sessionHash)!!

    fun lastInFileName(sessionHash: String): String? =
        jdbc.query(
            "SELECT file_name FROM records WHERE session_hash = ? AND role = 'in' ORDER BY seq DESC",
            { rs, _ -> rs.getString(1) }, sessionHash,
        ).firstOrNull()

    fun count(): Long = jdbc.queryForObject("SELECT count(*) FROM records", Long::class.java)!!

    fun exists(id: Long): Boolean =
        jdbc.queryForObject("SELECT count(*) FROM records WHERE id = ?", Long::class.java, id)!! > 0

    /** 按文件名取一行(测试与查询共用)。 */
    fun findByFileName(fileName: String): Map<String, Any?> =
        jdbc.queryForMap("SELECT * FROM records WHERE file_name = ?", fileName)

    fun findById(id: Long): RecordRef? =
        jdbc.query("SELECT * FROM records WHERE id = ?", rowMapper, id).firstOrNull()
            ?.let { it.copy(labels = labelsFor(jdbc, listOf(it.id))[it.id].orEmpty()) }

    fun projects(): List<ProjectSummary> =
        jdbc.query(
            """
            SELECT project,
                   COUNT(DISTINCT session_hash) AS sessions,
                   COUNT(*) AS records,
                   MAX(ts) AS last_ts,
                   COALESCE(SUM(cost), 0) AS cost
            FROM records GROUP BY project ORDER BY last_ts DESC
            """.trimIndent(),
        ) { rs, _ ->
            ProjectSummary(
                project = rs.getString("project"),
                sessions = rs.getLong("sessions"),
                records = rs.getLong("records"),
                lastTs = rs.getString("last_ts"),
                cost = rs.getDouble("cost"),
            )
        }

    fun sessions(project: String): List<SessionSummary> {
        val models = modelsBySession(project)
        return jdbc.query(
            """
            SELECT session_hash, MIN(ts) AS started_at, MAX(ts) AS ended_at,
                   SUM(CASE WHEN role = 'out' THEN 1 ELSE 0 END) AS turns,
                   COALESCE(SUM(cost), 0) AS cost
            FROM records WHERE project = ?
            GROUP BY session_hash ORDER BY started_at DESC
            """.trimIndent(),
            { rs, _ ->
                val hash = rs.getString("session_hash")
                SessionSummary(
                    sessionHash = hash,
                    startedAt = rs.getString("started_at"),
                    endedAt = rs.getString("ended_at"),
                    turns = rs.getLong("turns"),
                    cost = rs.getDouble("cost"),
                    models = models[hash].orEmpty(),
                )
            },
            project,
        )
    }

    /** 会话内 model 出现顺序(独立查询,绕开 group_concat/string_agg 方言差异)。 */
    private fun modelsBySession(project: String): Map<String, List<String>> =
        jdbc.query(
            """
            SELECT session_hash, model, MIN(seq) AS first_seq FROM records
            WHERE project = ? AND role = 'out' AND model IS NOT NULL
            GROUP BY session_hash, model ORDER BY session_hash, first_seq
            """.trimIndent(),
            { rs, _ -> Triple(rs.getString("session_hash"), rs.getString("model"), rs.getLong("first_seq")) },
            project,
        ).groupBy({ it.first }, { it.second })

    /** 一轮的全部记录(轮 key 命中 turn 字段或自身文件名):第三列视图用,只取该轮。 */
    fun turnRecords(sessionHash: String, turnKey: String): List<RecordRef> =
        jdbc.query(
            "SELECT * FROM records WHERE session_hash = ? AND (turn = ? OR file_name = ?) ORDER BY seq",
            rowMapper, sessionHash, turnKey, "$turnKey.md",
        )

    /** 一轮 detail 记录的一页(第三列分页):按 (ts, seq) 排,与 DetailView 的轮内顺序一致;返回本页记录与总数。 */
    fun turnDetailPage(sessionHash: String, turnKey: String, offset: Int, limit: Int, includeSys: Boolean = false): Pair<List<RecordRef>, Int> {
        val sysClause = if (includeSys) "" else " AND role <> 'sys'"
        val total = jdbc.queryForObject(
            "SELECT count(*) FROM records WHERE session_hash = ? AND (turn = ? OR file_name = ?) AND tier = 'detail'$sysClause",
            Int::class.java, sessionHash, turnKey, "$turnKey.md",
        )!!
        val refs = jdbc.query(
            """SELECT * FROM records WHERE session_hash = ? AND (turn = ? OR file_name = ?) AND tier = 'detail'$sysClause
               ORDER BY ts, seq LIMIT ? OFFSET ?""".trimIndent(),
            rowMapper, sessionHash, turnKey, "$turnKey.md", limit, offset,
        )
        return refs to total
    }

    fun sessionRecords(sessionHash: String): List<RecordRef> {        val refs = jdbc.query("SELECT * FROM records WHERE session_hash = ? ORDER BY seq", rowMapper, sessionHash)
        val labels = labelsFor(jdbc, refs.map { it.id })
        return refs.map { it.copy(labels = labels[it.id].orEmpty()) }
    }

    /** 项目全部记录(跨会话时间线用):按 (ts, seq) 排,seq 只在会话内有序。 */
    fun projectRecords(project: String): List<RecordRef> {
        val refs = jdbc.query(
            "SELECT * FROM records WHERE project = ? ORDER BY ts, seq", rowMapper, project,
        )
        val labels = labelsFor(jdbc, refs.map { it.id })
        return refs.map { it.copy(labels = labels[it.id].orEmpty()) }
    }

    /** 轮索引(项目级):key = 轮标识,mts = 轮内最早 ts,按新→旧。 */
    data class TurnIndexEntry(val key: String, val minTs: String, val sessionHash: String)

    fun projectTurnIndex(project: String): List<TurnIndexEntry> =
        jdbc.query(
            """SELECT COALESCE(turn, file_name) AS k, MIN(ts) AS mts, MIN(session_hash) AS sess
               FROM records WHERE project = ?
               GROUP BY COALESCE(turn, file_name) ORDER BY mts DESC""".trimIndent(),
            { rs, _ -> TurnIndexEntry(rs.getString("k"), rs.getString("mts"), rs.getString("sess")) },
            project,
        )

    /** 取指定几个轮的全部记录(轮分页窗口)。 */
    fun recordsByTurnKeys(project: String, keys: List<String>): List<RecordRef> {
        if (keys.isEmpty()) return emptyList()
        val placeholders = keys.joinToString(",") { "?" }
        val refs = jdbc.query(
            "SELECT * FROM records WHERE project = ? AND COALESCE(turn, file_name) IN ($placeholders) ORDER BY ts, seq",
            rowMapper, project, *keys.toTypedArray(),
        )
        val labels = labelsFor(jdbc, refs.map { it.id })
        return refs.map { it.copy(labels = labels[it.id].orEmpty()) }
    }

    private val rowMapper = RowMapper { rs, _ ->
        RecordRef(
            id = rs.getLong("id"),
            record = ParsedRecord(
                fileName = rs.getString("file_name"),
                sessionHash = rs.getString("session_hash"),
                project = rs.getString("project"),
                cwd = rs.getString("cwd"),
                ts = rs.getString("ts"),
                seq = rs.getLong("seq"),
                role = rs.getString("role"),
                tier = rs.getString("tier"),
                parent = rs.getString("parent"),
                turn = rs.getString("turn"),
                source = rs.getString("source"),
                provider = rs.getString("provider"),
                model = rs.getString("model"),
                stopReason = rs.getString("stop_reason"),
                tokensIn = rs.getLong("tokens_in").takeUnless { rs.wasNull() },
                tokensOut = rs.getLong("tokens_out").takeUnless { rs.wasNull() },
                tokensJson = rs.getString("tokens_json"),
                cost = rs.getDouble("cost").takeUnless { rs.wasNull() },
                thinkingLevel = rs.getString("thinking_level"),
                toolName = rs.getString("tool_name"),
                toolCallId = rs.getString("tool_call_id"),
                isError = rs.getInt("is_error").takeUnless { rs.wasNull() }?.let { it != 0 },
                images = rs.getLong("images").takeUnless { rs.wasNull() },
                chars = rs.getLong("chars").takeUnless { rs.wasNull() },
                contentHash = rs.getString("content_hash"),
                extraJson = rs.getString("extra_json"),
                body = rs.getString("body"),
            ),
        )
    }

    companion object {
        /** record → label 名列表(一条 SQL 批量取,时间线/搜索/详情共用)。 */
        fun labelsFor(jdbc: JdbcTemplate, ids: List<Long>): Map<Long, List<String>> {
            if (ids.isEmpty()) return emptyMap()
            val placeholders = ids.joinToString(",") { "?" }
            return jdbc.query(
                "SELECT rl.record_id, l.name FROM record_labels rl JOIN labels l ON l.id = rl.label_id " +
                    "WHERE rl.record_id IN ($placeholders) ORDER BY l.name",
                { rs, _ -> rs.getLong("record_id") to rs.getString("name") },
                *ids.toTypedArray(),
            ).groupBy({ it.first }, { it.second })
        }
    }
}
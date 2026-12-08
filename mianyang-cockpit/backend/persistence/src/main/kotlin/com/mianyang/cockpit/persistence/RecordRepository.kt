package com.mianyang.cockpit.persistence

import com.mianyang.cockpit.domain.ParsedRecord
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

/** records 表读写。SQL 全 ANSI(ADR-001),不用方言函数。 */
@Repository
class RecordRepository(private val jdbc: JdbcTemplate) {
    fun existsByFileName(fileName: String): Boolean =
        jdbc.queryForObject("SELECT count(*) FROM records WHERE file_name = ?", Long::class.java, fileName)!! > 0

    fun insert(r: ParsedRecord): Long {
        jdbc.update(
            """
            INSERT INTO records (file_name, session_hash, project, cwd, ts, seq, role, tier, parent, turn,
              source, provider, model, stop_reason, tokens_in, tokens_out, tokens_json, cost, thinking_level,
              tool_name, tool_call_id, is_error, images, chars, content_hash, extra_json, body)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """.trimIndent(),
            r.fileName, r.sessionHash, r.project, r.cwd, r.ts, r.seq, r.role, r.tier, r.parent, r.turn,
            r.source, r.provider, r.model, r.stopReason, r.tokensIn, r.tokensOut, r.tokensJson, r.cost,
            r.thinkingLevel, r.toolName, r.toolCallId, r.isError?.let { if (it) 1 else 0 }, r.images, r.chars,
            r.contentHash, r.extraJson, r.body,
        )
        return jdbc.queryForObject("SELECT last_insert_rowid()", Long::class.java)!!
    }

    fun count(): Long = jdbc.queryForObject("SELECT count(*) FROM records", Long::class.java)!!

    /** 按文件名取一行(测试与 W2 查询共用)。 */
    fun findByFileName(fileName: String): Map<String, Any?> =
        jdbc.queryForMap("SELECT * FROM records WHERE file_name = ?", fileName)
}
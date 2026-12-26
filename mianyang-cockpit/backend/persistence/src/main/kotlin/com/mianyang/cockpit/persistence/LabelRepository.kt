package com.mianyang.cockpit.persistence

import com.mianyang.cockpit.domain.TimelineAssembler
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Repository

/** label CRUD 与 record 级挂摘(需求文档 §L1 label 体系;改名走 id,天然级联)。 */
data class LabelRow(val id: Long, val name: String, val createdAt: String, val records: Long)

@Repository
class LabelRepository(
    private val jdbc: JdbcTemplate,
    private val records: RecordRepository,
) {
    fun list(): List<LabelRow> =
        jdbc.query(
            """
            SELECT l.id, l.name, l.created_at, COUNT(rl.record_id) AS records
            FROM labels l LEFT JOIN record_labels rl ON rl.label_id = l.id
            GROUP BY l.id, l.name, l.created_at ORDER BY l.name
            """.trimIndent(),
        ) { rs, _ ->
            LabelRow(rs.getLong("id"), rs.getString("name"), rs.getString("created_at"), rs.getLong("records"))
        }

    fun find(id: Long): LabelRow? =
        jdbc.query(
            """
            SELECT l.id, l.name, l.created_at, COUNT(rl.record_id) AS records
            FROM labels l LEFT JOIN record_labels rl ON rl.label_id = l.id
            WHERE l.id = ? GROUP BY l.id, l.name, l.created_at
            """.trimIndent(),
            { rs, _ ->
                LabelRow(rs.getLong("id"), rs.getString("name"), rs.getString("created_at"), rs.getLong("records"))
            },
            id,
        ).firstOrNull()

    fun findByName(name: String): LabelRow? = list().firstOrNull { it.name == name }

    fun create(name: String, createdAt: String): Long {
        // PG 无 last_insert_rowid;name UNIQUE,回查即可
        jdbc.update("INSERT INTO labels (name, created_at) VALUES (?, ?)", name, createdAt)
        return jdbc.queryForObject("SELECT id FROM labels WHERE name = ?", Long::class.java, name)!!
    }

    /** 返回 false = 无此 id。record_labels 按 id 引用,改名不需要动别的表。 */
    fun rename(id: Long, name: String): Boolean =
        jdbc.update("UPDATE labels SET name = ? WHERE id = ?", name, id) > 0

    fun delete(id: Long): Boolean {
        jdbc.update("DELETE FROM record_labels WHERE label_id = ?", id)
        return jdbc.update("DELETE FROM labels WHERE id = ?", id) > 0
    }

    fun attachRecord(recordId: Long, labelId: Long): Boolean =
        jdbc.update(
            "INSERT INTO record_labels (record_id, label_id) SELECT ?, ? " +
                "WHERE NOT EXISTS (SELECT 1 FROM record_labels WHERE record_id = ? AND label_id = ?)",
            recordId, labelId, recordId, labelId,
        ) > 0

    fun detachRecord(recordId: Long, labelId: Long): Boolean =
        jdbc.update("DELETE FROM record_labels WHERE record_id = ? AND label_id = ?", recordId, labelId) > 0
    fun recordExists(recordId: Long): Boolean = records.exists(recordId)

    /** 「标整轮」:turn 内所有 record(含 tool/detail)一起挂上,一次展开。 */
    fun attachTurn(sessionHash: String, turnKey: String, labelId: Long): Int =
        records.sessionRecords(sessionHash)
            .filter { TimelineAssembler.turnKey(it.record) == turnKey }
            .count { attachRecord(it.id, labelId) }
}
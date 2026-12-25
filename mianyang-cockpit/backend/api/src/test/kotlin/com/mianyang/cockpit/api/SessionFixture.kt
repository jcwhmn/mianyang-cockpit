package com.mianyang.cockpit.api

import java.nio.file.Files
import java.nio.file.Path
import java.sql.Connection
import org.springframework.jdbc.core.JdbcTemplate

/** 测试用 session JSONL fixture(MIANYANG-20):取代旧 md fixture。 */
object SessionFixture {
    const val SESSION_ID = "aaaa1111-d409-75c7-a48e-b5ffdb07034d"
    const val SESSION_HASH = "a6a1a0c3"
    const val TURN_KEY = "20261208043232-0000-a6a1a0c3-in"
    const val REL_FILE = "--D--code-yangzhou--/2026-12-08T04-32-30-000Z_$SESSION_ID.jsonl"

    private val TABLES = listOf(
        "record_labels", "labels", "records", "ingest_offsets", "session_blocks", "session_messages",
        "session_usage", "tool_calls", "sessions", "large_blobs", "flow_actions", "qa_runs", "engine_cycles",
    )

    fun reset(jdbc: JdbcTemplate) {
        TABLES.forEach { jdbc.update("DELETE FROM $it") }
    }

    fun seed(root: Path, rel: String = REL_FILE, resource: String = "session-a6a1a0c3.jsonl") {
        val file = root.resolve(rel)
        Files.createDirectories(file.parent)
        Files.writeString(file, SessionFixture::class.java.getResource("/fixtures/$resource")!!.readText())
    }
}

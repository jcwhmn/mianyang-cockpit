package com.mianyang.cockpit.api

import java.nio.file.Files
import java.nio.file.Path
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.client.RestTemplate
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** MIANYANG-20 验收:JSONL 增量摄取(offset/续写幂等)、分层表、大块 blob、按票三路聚合。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class IngestIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-session-ingest")
        private val dbPath: String = Files.createTempFile("cockpit-session-ingest", ".db").toString()

        @DynamicPropertySource
        @JvmStatic
        fun props(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "jdbc:postgresql://localhost:5432/mianyang_test" }
            registry.add("mianyang.session-dir") { root.resolve("sessions").toString() }
            registry.add("mianyang.flow-dir") { root.resolve("flow").toString() }
            registry.add("mianyang.qa-index-file") { root.resolve("qa-index.jsonl").toString() }
            registry.add("mianyang.ingest.interval-ms") { "3600000" }
        }
    }

    @LocalServerPort
    var port: Int = 0

    @Autowired
    lateinit var ingest: IngestService

    @Autowired
    lateinit var jdbc: JdbcTemplate

    private val rest get() = RestTemplate()
    private val sessionsDir: Path = root.resolve("sessions")
    private val flowDir: Path = root.resolve("flow")
    private val qaFile: Path = root.resolve("qa-index.jsonl")

    @BeforeEach
    fun reset() {
        SessionFixture.reset(jdbc)
        sessionsDir.toFile().deleteRecursively()
        flowDir.toFile().deleteRecursively()
        Files.deleteIfExists(qaFile)
        sessionsDir.toFile().mkdirs()
    }

    @Test
    fun `ingests session jsonl into projection and layered tables`() {
        SessionFixture.seed(sessionsDir)
        val report = ingest.run()

        assertEquals(4, report.ingested)
        assertEquals(1, report.sessions)
        assertEquals(4, report.messages)
        assertEquals(2, report.usage)
        assertEquals(1, report.toolCalls)
        assertTrue(report.blocks >= 4)
        assertEquals(4L, count("records"))
        assertEquals(1L, count("sessions"))
        assertEquals(4L, count("session_messages"))
        assertEquals(1L, count("tool_calls"))
        assertEquals(2L, count("session_usage"))

        val projects = rest.getForObject("http://localhost:$port/api/projects", List::class.java)!!
        @Suppress("UNCHECKED_CAST")
        val p = projects.first() as Map<String, Any?>
        assertEquals("yangzhou", p["project"])
        assertEquals(4, (p["records"] as Number).toInt())

        val toolId = jdbc.queryForObject("SELECT id FROM records WHERE role = 'tool'", Long::class.java)!!
        val details = rest.getForObject("http://localhost:$port/api/records/$toolId/details", Map::class.java)!!
        assertTrue((details["total"] as Number).toInt() >= 2)

        val outId = jdbc.queryForObject("SELECT id FROM records WHERE role = 'out' LIMIT 1", Long::class.java)!!
        val outDetail = rest.getForObject("http://localhost:$port/api/records/$outId/detail", Map::class.java)!!
        assertEquals("glm-5.3-flash", outDetail["model"])
        assertEquals(180, (outDetail["tokensIn"] as Number).toInt())
        val usage = jdbc.queryForMap("SELECT * FROM session_usage LIMIT 1")
        assertEquals(18797L, (usage["total_tokens"] as Number).toLong())
    }

    @Test
    fun `append to same session only ingests new lines and is idempotent`() {
        SessionFixture.seed(sessionsDir)
        assertEquals(4, ingest.run().ingested)
        assertEquals(4L, count("records"))

        val file = sessionsDir.resolve(SessionFixture.REL_FILE)
        val append = listOf(
            """{"type":"message","id":"m5","parentId":"m4","timestamp":"2026-12-08T06:00:00Z","message":{"role":"user","content":[{"type":"text","text":"再补一句"}],"timestamp":1794117600000}}""",
            """{"type":"message","id":"m6","parentId":"m5","timestamp":"2026-12-08T06:00:02Z","message":{"role":"assistant","content":[{"type":"text","text":"好的"}],"provider":"zai","model":"glm-5.3-flash","usage":{"input":10,"output":5,"cost":{"total":0.00001}},"stopReason":"stop","timestamp":1794117602000}}""",
        ).joinToString("\n")
        Files.writeString(file, Files.readString(file) + append + "\n")

        val second = ingest.run()
        assertEquals(2, second.ingested)
        assertEquals(6L, count("records"))
        assertEquals(2L, countWhere("records WHERE role = 'in'"))
        // 同一 offset 再跑一次 → 零新增
        val third = ingest.run()
        assertEquals(0, third.ingested)
        assertEquals(6L, count("records"))
    }

    @Test
    fun `ticket aggregates sessions flow actions and qa runs`() {
        val sid = "dev-YPJ-214"
        val dir = sessionsDir.resolve("--D--code-yangzhou--")
        Files.createDirectories(dir)
        Files.writeString(
            dir.resolve("2026-12-24T11-00-00-000Z_$sid.jsonl"),
            listOf(
                """{"type":"session","version":3,"id":"$sid","timestamp":"2026-12-24T11:00:00Z","cwd":"D:\\code\\yangzhou"}""",
                """{"type":"message","id":"a1","timestamp":"2026-12-24T11:00:01Z","message":{"role":"user","content":[{"type":"text","text":"实现票功能"}],"timestamp":1}}""",
                """{"type":"message","id":"a2","parentId":"a1","timestamp":"2026-12-24T11:00:05Z","message":{"role":"assistant","content":[{"type":"text","text":"完成"}],"provider":"zai","model":"glm-5.3-flash","usage":{"input":10,"output":5,"cost":{"total":0.0001}},"stopReason":"stop","timestamp":2}}""",
            ).joinToString("\n") + "\n",
        )
        val flowActionFile = flowDir.resolve("yangzhou/actions.jsonl")
        Files.createDirectories(flowActionFile.parent)
        Files.writeString(
            flowActionFile,
            """{"at":"2026-12-24T11:01:00Z","ticket":"YPJ-214","action":"create-pr","tier":"auto","key":"pr:YPJ-214:abc","ms":120,"result":"ok","revert":"gh pr close 99"}""" + "\n",
        )
        Files.writeString(
            qaFile,
            """{"ticket":"YPJ-214","headSha":"abc","run":"2026-12-24T11-12-29","rework":true,"checklist":{"e2e":"web/e2e/x.spec.ts"},"buildMs":27000,"e2eMs":91000,"verdict":"create-pr","failures":[],"env":false}""" + "\n",
        )

        val first = ingest.run()
        assertEquals(1, first.flowActions)
        assertEquals(1, first.qaRuns)
        val second = ingest.run()
        assertEquals(0, second.flowActions)
        assertEquals(0, second.qaRuns)

        val body = rest.getForObject("http://localhost:$port/api/tickets/YPJ-214", Map::class.java)!!
        assertEquals("YPJ-214", body["ticket"])
        @Suppress("UNCHECKED_CAST")
        val sessions = body["sessions"] as List<Map<String, Any?>>
        assertEquals(1, sessions.size)
        assertEquals(1, (sessions.first()["turns"] as Number).toInt())
        @Suppress("UNCHECKED_CAST")
        val events = body["events"] as List<Map<String, Any?>>
        assertEquals(setOf("session", "flow", "qa"), events.map { it["source"] }.toSet())
        val ts = events.map { it["ts"] as String }
        assertEquals(ts.sorted(), ts)
        assertTrue(events.any { it["source"] == "flow" && it["revert"] == "gh pr close 99" })
        assertTrue(events.any { it["source"] == "qa" && it["verdict"] == "create-pr" })
    }

    @Test
    fun `large tool output goes to blob table and full raw is on demand`() {
        val large = "L".repeat(20_000)
        val sid = "big-tool"
        val dir = sessionsDir.resolve("--D--code-yangzhou--")
        Files.createDirectories(dir)
        Files.writeString(
            dir.resolve("2026-12-24T12-00-00-000Z_$sid.jsonl"),
            listOf(
                """{"type":"session","version":3,"id":"$sid","timestamp":"2026-12-24T12:00:00Z","cwd":"D:\\code\\yangzhou"}""",
                """{"type":"message","id":"t1","timestamp":"2026-12-24T12:00:01Z","message":{"role":"toolResult","toolCallId":"call_x","toolName":"bash","content":[{"type":"text","text":"$large"}],"isError":false,"timestamp":1}}""",
            ).joinToString("\n") + "\n",
        )

        val report = ingest.run()
        assertEquals(1, report.ingested)
        val row = jdbc.queryForMap("SELECT id, chars, length(body) AS blen, blob_id FROM records WHERE role = 'tool'")
        val id = (row["id"] as Number).toLong()
        assertEquals(20_000L, (row["chars"] as Number).toLong())
        assertTrue((row["blen"] as Number).toInt() < 20_000)
        val blobId = (assertNotNull(row["blob_id"]) as Number).toLong()
        assertEquals(20_000, jdbc.queryForObject("SELECT chars FROM large_blobs WHERE id = ?", Int::class.java, blobId))

        val raw = rest.getForObject("http://localhost:$port/api/records/$id/raw", String::class.java)!!
        assertEquals(20_000, raw.length)
        val viaBlob = rest.getForObject("http://localhost:$port/api/blobs/$blobId", String::class.java)!!
        assertEquals(20_000, viaBlob.length)
    }

    private fun count(table: String): Long =
        jdbc.queryForObject("SELECT count(*) FROM $table", Long::class.java)!!

    private fun countWhere(whereFrom: String): Long =
        jdbc.queryForObject("SELECT count(*) FROM $whereFrom", Long::class.java)!!
}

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
import kotlin.test.assertNull
import kotlin.test.assertTrue
/** MIANYANG-35 验收:cycle.jsonl 第四路摄取(offset 幂等)、查询 API、大字段走 blob。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class EngineCycleIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-engine-ingest")
        private val dbPath: String = Files.createTempFile("cockpit-engine-ingest", ".db").toString()
        @DynamicPropertySource
        @JvmStatic
        fun props(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "jdbc:postgresql://localhost:5432/mianyang_test" }
            registry.add("mianyang.session-dir") { root.resolve("sessions").toString() }
            registry.add("mianyang.flow-dir") { root.resolve("flow").toString() }
            registry.add("mianyang.qa-index-file") { root.resolve("no-qa.jsonl").toString() }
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
    private val flowDir: Path = root.resolve("flow")
    @BeforeEach
    fun reset() {
        SessionFixture.reset(jdbc)
        flowDir.toFile().deleteRecursively()
        Files.createDirectories(flowDir)
    }
    private fun cycleLine(ts: String, tickets: Int, board: Int, backlog: Int, findingsTotal: Int, extra: String = ""): String =
        """{"ts":"$ts","project":"yangzhou","ms":10595,"tickets":$tickets,"board":$board,"backlog":$backlog,""" +
            """"findings":{"total":$findingsTotal,"bySubstate":{"unassigned":3,"green-ready":1,"blocked":${findingsTotal - 4}}},""" +
            """"executed":[{"ticket":"YPJ-1","action":"create-pr"}],"planned":$findingsTotal,""" +
            """"cards":[{"ticket":"YPJ-2","kind":"ask"}],"receipts":[],"approved":[],""" +
            """"signals":{"consumed":0,"planned":0},"woken":{"dev":0,"mt":0},"warnings":[]$extra}"""
    private fun writeCycle(project: String, vararg lines: String) {
        val f = flowDir.resolve(project).resolve("cycle.jsonl")
        Files.createDirectories(f.parent)
        Files.writeString(f, lines.joinToString("\n") + "\n")
    }
    @Test
    fun `ingests cycle jsonl with parsed fields offset idempotence and api query`() {
        val l1 = cycleLine("2026-12-25T22:00:00.000Z", 7, 7, 25, 11)
        val l2 = cycleLine("2026-12-25T22:01:00.000Z", 5, 5, 27, 7)
        writeCycle("yangzhou", l1, l2)
        val first = ingest.run()
        assertEquals(2, first.engineCycles)
        assertEquals(2L, count("engine_cycles"))
        val row = jdbc.queryForMap("SELECT * FROM engine_cycles WHERE ts = '2026-12-25T22:00:00.000Z'")
        assertEquals(11L, (row["findings_total"] as Number).toLong())
        assertEquals(7L, (row["tickets"] as Number).toLong())
        assertEquals(7L, (row["board"] as Number).toLong())
        assertEquals(25L, (row["backlog"] as Number).toLong())
        assertEquals("yangzhou", row["project"])
        assertEquals(l1, row["raw_json"])
        assertNull(row["blob_id"])
        assertTrue((row["findings_by_substate_json"] as String).contains("\"green-ready\":1"))
        // 同文件无新增 → 幂等
        val second = ingest.run()
        assertEquals(0, second.engineCycles)
        assertEquals(2L, count("engine_cycles"))
        // 追加一轮 → 只增 1 行
        val l3 = cycleLine("2026-12-25T22:02:00.000Z", 9, 8, 24, 12)
        val f = flowDir.resolve("yangzhou/cycle.jsonl")
        Files.writeString(f, Files.readString(f) + l3 + "\n")
        val third = ingest.run()
        assertEquals(1, third.engineCycles)
        assertEquals(3L, count("engine_cycles"))
        // API:倒序 + limit + 字段形状
        @Suppress("UNCHECKED_CAST")
        val latest = rest.getForObject("http://localhost:$port/api/engine/cycles?limit=2", List::class.java) as List<Map<String, Any?>>
        assertEquals(2, latest.size)
        assertEquals("2026-12-25T22:02:00.000Z", latest[0]["ts"])
        assertEquals(9, (latest[0]["tickets"] as Number).toInt())
        assertEquals(8, (latest[0]["board"] as Number).toInt())
        assertEquals(24, (latest[0]["backlog"] as Number).toInt())
        assertEquals(12, (latest[0]["planned"] as Number).toInt())
        assertNotNull(latest[0]["findings"])
        @Suppress("UNCHECKED_CAST")
        val findings = latest[0]["findings"] as Map<String, Any?>
        assertEquals(12, (findings["total"] as Number).toInt())
        @Suppress("UNCHECKED_CAST")
        val substate = findings["bySubstate"] as Map<String, Any?>
        assertEquals(3, (substate["unassigned"] as Number).toInt())
        @Suppress("UNCHECKED_CAST")
        val executed = latest[0]["executed"] as List<Map<String, Any?>>
        assertEquals("YPJ-1", executed.first()["ticket"])
        @Suppress("UNCHECKED_CAST")
        val cards = latest[0]["cards"] as List<Map<String, Any?>>
        assertEquals("ask", cards.first()["kind"])
        assertNotNull(latest[0]["rawJson"])
        assertNull(latest[0]["blobId"])
        // 项目过滤 + limit
        writeCycle("other", cycleLine("2026-12-25T23:00:00.000Z", 1, 1, 1, 1))
        assertEquals(1, ingest.run().engineCycles)
        @Suppress("UNCHECKED_CAST")
        val yangzhou = rest.getForObject("http://localhost:$port/api/engine/cycles?project=yangzhou&limit=999", List::class.java) as List<Map<String, Any?>>
        assertEquals(3, yangzhou.size)
        @Suppress("UNCHECKED_CAST")
        val other = rest.getForObject("http://localhost:$port/api/engine/cycles?project=other", List::class.java) as List<Map<String, Any?>>
        assertEquals(1, other.size)
        @Suppress("UNCHECKED_CAST")
        val one = rest.getForObject("http://localhost:$port/api/engine/cycles?project=yangzhou&limit=1", List::class.java) as List<Map<String, Any?>>
        assertEquals(1, one.size)
    }
    @Test
    fun `large cycle raw goes to blob while summary columns stay usable`() {
        val detail = (1..120).joinToString(",") { """{"ticket":"YPJ-$it","action":"wake-dev","note":"${"x".repeat(40)}"}""" }
        val line = cycleLine("2026-12-25T22:10:00.000Z", 7, 7, 25, 11, ""","findingsDetail":[$detail]""")
        assertTrue(line.length > 4096)
        writeCycle("yangzhou", line)
        val report = ingest.run()
        assertEquals(1, report.engineCycles)
        assertEquals(0, report.rejected.size)
        val rows = jdbc.queryForList("SELECT * FROM engine_cycles")
        assertEquals(1, rows.size)
        val row = rows.first()
        assertNull(row["raw_json"])
        val blobId = (assertNotNull(row["blob_id"]) as Number).toLong()
        assertEquals(line.length, jdbc.queryForObject("SELECT chars FROM large_blobs WHERE id = ?", Int::class.java, blobId))
        val blob = rest.getForObject("http://localhost:$port/api/blobs/$blobId", String::class.java)!!
        assertEquals(line, blob)
        assertTrue(blob.contains("\"findingsDetail\""))
        @Suppress("UNCHECKED_CAST")
        val api = rest.getForObject("http://localhost:$port/api/engine/cycles", List::class.java) as List<Map<String, Any?>>
        assertEquals(1, api.size)
        assertNull(api[0]["rawJson"])
        assertEquals(blobId, (api[0]["blobId"] as Number).toLong())
        @Suppress("UNCHECKED_CAST")
        val findings = api[0]["findings"] as Map<String, Any?>
        assertEquals(11, (findings["total"] as Number).toInt())
    }
    @Test
    fun `MIANYANG-51 error cycle line ingests with null summary columns`() {
        val line = """{"ts":"2026-12-25T22:20:00.000Z","project":"yangzhou","phase":"error","ms":55,"error":"tracker.listTickets: HTTP 401"}"""
        writeCycle("yangzhou", line)
        val report = ingest.run()
        assertEquals(1, report.engineCycles)
        assertEquals(0, report.rejected.size)
        val row = jdbc.queryForMap("SELECT * FROM engine_cycles")
        assertNull(row["findings_total"])
        assertNull(row["tickets"])
        assertEquals(55L, (row["ms"] as Number).toLong())
        assertEquals(line, row["raw_json"])
        @Suppress("UNCHECKED_CAST")
        val api = rest.getForObject("http://localhost:$port/api/engine/cycles", List::class.java) as List<Map<String, Any?>>
        assertEquals(1, api.size)
        assertNull(api[0]["findings"], "error 行无派生摘要 → findings 为 null")
        assertNull(api[0]["executed"])
        assertTrue((api[0]["rawJson"] as String).contains("HTTP 401"))
    }

    private fun count(table: String): Long =
        jdbc.queryForObject("SELECT count(*) FROM $table", Long::class.java)!!
}

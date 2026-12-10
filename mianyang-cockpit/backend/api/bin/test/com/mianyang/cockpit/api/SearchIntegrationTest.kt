package com.mianyang.cockpit.api

import java.nio.file.Files
import java.nio.file.Path
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.client.HttpClientErrorException
import org.springframework.web.client.RestTemplate
import kotlin.io.path.createDirectories
import kotlin.io.path.listDirectoryEntries
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** W4 验收:中文(≥3 字,FTS trigram)与两字词(退 LIKE)都命中;wire 不入索引;过滤可组合。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SearchIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-search")
        private val dbPath: String = Files.createTempFile("cockpit-search", ".db").toString()

        @DynamicPropertySource
        @JvmStatic
        fun props(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "jdbc:sqlite:$dbPath" }
            registry.add("mianyang.record-dir") { root.toString() }
            registry.add("mianyang.ingest.interval-ms") { "3600000" }
        }
    }

    @LocalServerPort
    var port: Int = 0

    @Autowired
    lateinit var ingest: IngestService

    @Autowired
    lateinit var jdbc: JdbcTemplate

    @Autowired
    lateinit var labels: com.mianyang.cockpit.persistence.LabelRepository

    private val rest get() = RestTemplate()

    private val projectDir: Path = root.resolve("yangzhou")

    @BeforeEach
    fun seed() {
        jdbc.update("DELETE FROM record_labels")
        jdbc.update("DELETE FROM labels")
        jdbc.update("DELETE FROM records")
        projectDir.createDirectories()
        projectDir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        ingest.processedDir.createDirectoriesIfMissing()
        ingest.processedDir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        listOf(
            "20261208043232-0016-a6a1a0c3-in.md",
            "20261208043232-0018-a6a1a0c3-out.md",
            "20261208043236-0019-a6a1a0c3-tool.md",
            "20261208043236-0020-a6a1a0c3-wire.md",
        ).forEach { Files.writeString(projectDir.resolve(it), javaClass.getResource("/fixtures/$it")!!.readText()) }
        ingest.run()
    }

    private fun Path.createDirectoriesIfMissing() = toFile().mkdirs()

    private fun search(query: String): Map<String, Any?> =
        rest.getForObject("http://localhost:$port/api/search?$query", Map::class.java) as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun hits(body: Map<String, Any?>): List<Map<String, Any?>> =
        (body["sessions"] as List<Map<String, Any?>>)
            .flatMap { it["turns"] as List<Map<String, Any?>> }
            .flatMap { it["hits"] as List<Map<String, Any?>> }

    @Test
    fun `chinese phrase hits overview and tool bodies with highlight`() {
        val body = search("q=正确的分支")
        val h = hits(body)
        assertTrue(h.isNotEmpty())
        val inId = jdbc.queryForObject("SELECT id FROM records WHERE role = 'in'", Long::class.java)!!
        val inHit = h.first { it["recordId"] as Int == inId.toInt() }
        assertTrue((inHit["snippet"] as String).contains("<mark>"))
        // 分组:sessionHash → turnKey
        @Suppress("UNCHECKED_CAST")
        val session = (body["sessions"] as List<Map<String, Any?>>).first()
        assertEquals("a6a1a0c3", session["sessionHash"])
        @Suppress("UNCHECKED_CAST")
        val turn = (session["turns"] as List<Map<String, Any?>>).first()
        assertEquals("20261208043232-0016-a6a1a0c3-in", turn["turnKey"])
    }

    @Test
    fun `two character chinese falls back to LIKE`() {
        val h = hits(search("q=分支"))
        assertTrue(h.isNotEmpty())
        // 短查询片段是原文摘录,无高亮标记,且被裁短(不能把整段工具输出塞进响应)
        val snippet = h.first()["snippet"] as String
        assertTrue(snippet.contains("分支"))
        assertTrue(snippet.length <= 300)
        assertTrue(!snippet.contains("<mark>"))
    }

    @Test
    fun `wire is never indexed`() {
        val body = search("q=harness")
        assertEquals(0, (body["total"] as Number).toInt())
    }

    @Test
    fun `filters combine`() {
        assertEquals(1, (search("q=Switched&role=tool")["total"] as Number).toInt())
        assertEquals(0, (search("q=Switched&role=out")["total"] as Number).toInt())
        assertEquals(0, (search("q=Switched&isError=true")["total"] as Number).toInt())
        assertEquals(1, (search("q=Switched&isError=false")["total"] as Number).toInt())
        assertEquals(0, (search("q=Switched&project=mianyang")["total"] as Number).toInt())
        assertEquals(1, (search("q=Switched&from=2026-12-08&to=2026-12-08")["total"] as Number).toInt())
        assertEquals(0, (search("q=Switched&from=2026-12-09")["total"] as Number).toInt())
    }

    @Test
    fun `label filter finds labelled records only`() {
        val labelId = labels.create("研究", "2026-12-09T00:00:00Z")
        val recordId = jdbc.queryForObject("SELECT id FROM records WHERE role = 'tool'", Long::class.java)!!
        labels.attachRecord(recordId, labelId)
        assertEquals(1, (search("q=Switched&label=研究")["total"] as Number).toInt())
        assertEquals(0, (search("q=Switched&label=nope")["total"] as Number).toInt())
    }

    @Test
    fun `blank query is rejected or empty`() {
        try {
            val body = search("q=%20")
            assertEquals(0, (body["total"] as Number).toInt())
        } catch (e: HttpClientErrorException) {
            assertEquals(HttpStatus.BAD_REQUEST, e.statusCode)
        }
    }
}
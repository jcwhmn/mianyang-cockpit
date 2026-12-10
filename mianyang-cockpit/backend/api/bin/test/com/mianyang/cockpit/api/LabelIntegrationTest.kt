package com.mianyang.cockpit.api

import com.mianyang.cockpit.persistence.LabelRepository
import java.nio.file.Files
import java.nio.file.Path
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.http.HttpEntity
import org.springframework.http.HttpMethod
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

/** W5 验收:label 创建/改名(级联)/删除,record 挂摘,「标整轮」展开到该轮全部 record。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class LabelIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-labels")
        private val dbPath: String = Files.createTempFile("cockpit-labels", ".db").toString()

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
    lateinit var labels: LabelRepository

    private val rest get() = RestTemplate()
    private val projectDir: Path = root.resolve("yangzhou")

    @BeforeEach
    fun seed() {
        jdbc.update("DELETE FROM record_labels")
        jdbc.update("DELETE FROM labels")
        jdbc.update("DELETE FROM records")
        projectDir.createDirectories()
        projectDir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        ingest.processedDir.toFile().mkdirs()
        ingest.processedDir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        listOf(
            "20261208043232-0016-a6a1a0c3-in.md",
            "20261208043232-0018-a6a1a0c3-out.md",
            "20261208043236-0019-a6a1a0c3-tool.md",
            "20261208043236-0020-a6a1a0c3-wire.md",
        ).forEach { Files.writeString(projectDir.resolve(it), javaClass.getResource("/fixtures/$it")!!.readText()) }
        ingest.run()
    }

    private fun post(path: String, body: Any): Map<String, Any?> =
        rest.postForObject("http://localhost:$port$path", HttpEntity(body, jsonHeader()), Map::class.java) as Map<String, Any?>

    private fun jsonHeader() = org.springframework.http.HttpHeaders().apply {
        contentType = org.springframework.http.MediaType.APPLICATION_JSON
    }

    @Suppress("UNCHECKED_CAST")
    private fun list(): List<Map<String, Any?>> =
        rest.getForObject("http://localhost:$port/api/labels", List::class.java) as List<Map<String, Any?>>

    private fun toolId(): Long = jdbc.queryForObject("SELECT id FROM records WHERE role = 'tool'", Long::class.java)!!

    @Test
    fun `create list rename delete with cascade`() {
        val created = post("/api/labels", mapOf("name" to "研究"))
        val id = (created["id"] as Number).toLong()
        assertEquals("研究", created["name"])
        assertEquals(0, (created["records"] as Number).toInt())

        // 重名 → 409
        val dup = runCatching { post("/api/labels", mapOf("name" to "研究")) }
        assertEquals(HttpStatus.CONFLICT, (dup.exceptionOrNull() as HttpClientErrorException).statusCode)

        // 挂到 tool record,计数与搜索过滤同时生效
        rest.put("http://localhost:$port/api/records/${toolId()}/labels/$id", null)
        assertEquals(1, (list().first()["records"] as Number).toInt())

        // 改名:record_labels 按 id 引用 → 标注跟着新名字走
        val renamed = rest.exchange(
            "http://localhost:$port/api/labels/$id", HttpMethod.PUT,
            HttpEntity(mapOf("name" to "调研"), jsonHeader()), Map::class.java,
        ).body!!
        assertEquals("调研", renamed["name"])
        assertEquals(1, (renamed["records"] as Number).toInt())
        assertEquals(1, (search("q=Switched&label=调研")["total"] as Number).toInt())
        assertEquals(0, (search("q=Switched&label=研究")["total"] as Number).toInt())

        // 删除:标注一起清掉
        rest.delete("http://localhost:$port/api/labels/$id")
        assertTrue(list().isEmpty())
        assertEquals(0L, jdbc.queryForObject("SELECT count(*) FROM record_labels", Long::class.java)!!)
    }

    @Test
    fun `attach turn expands to every record of the turn`() {
        val id = (post("/api/labels", mapOf("name" to "整轮"))["id"] as Number).toLong()
        val turn = "20261208043232-0016-a6a1a0c3-in"
        val res = post("/api/sessions/a6a1a0c3/turns/$turn/labels/$id", mapOf<String, Any>())
        assertEquals(4, (res["affected"] as Number).toInt()) // in + out + tool + wire
        assertEquals(4, (list().first()["records"] as Number).toInt())
        // 幂等:再标一次不重复
        assertEquals(0, (post("/api/sessions/a6a1a0c3/turns/$turn/labels/$id", mapOf<String, Any>())["affected"] as Number).toInt())
    }

    @Test
    fun `detach and unknown ids`() {
        val id = (post("/api/labels", mapOf("name" to "x"))["id"] as Number).toLong()
        rest.put("http://localhost:$port/api/records/${toolId()}/labels/$id", null)
        rest.delete("http://localhost:$port/api/records/${toolId()}/labels/$id")
        assertEquals(0, (list().first()["records"] as Number).toInt())
        assertEquals(0L, jdbc.queryForObject("SELECT count(*) FROM record_labels", Long::class.java)!!)

        val missing = runCatching { rest.put("http://localhost:$port/api/records/999999/labels/$id", null) }
        assertEquals(HttpStatus.NOT_FOUND, (missing.exceptionOrNull() as HttpClientErrorException).statusCode)
    }

    @Test
    fun `timeline and search carry labels`() {
        val id = (post("/api/labels", mapOf("name" to "记账"))["id"] as Number).toLong()
        val turn = "20261208043232-0016-a6a1a0c3-in"
        post("/api/sessions/a6a1a0c3/turns/$turn/labels/$id", mapOf<String, Any>())
        val tl = rest.getForObject(
            "http://localhost:$port/api/sessions/a6a1a0c3/timeline", Map::class.java,
        ) as Map<*, *>
        @Suppress("UNCHECKED_CAST")
        val msg = (((tl["turns"] as List<Map<String, Any?>>).first()["messages"] as List<Map<String, Any?>>).first())
        assertEquals(listOf("记账"), (msg["labels"] as List<String>))
    }

    private fun search(query: String): Map<String, Any?> =
        rest.getForObject("http://localhost:$port/api/search?$query", Map::class.java) as Map<String, Any?>
}
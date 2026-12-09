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
import kotlin.io.path.createDirectories
import kotlin.io.path.listDirectoryEntries
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** W2 验收:摄取真实 fixture 后,项目/会话/时间线/详情四个只读端点形状正确。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class QueryIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-query")
        private val dbPath: String = Files.createTempFile("cockpit-query", ".db").toString()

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

    private val rest get() = RestTemplate()

    @BeforeEach
    fun seed() {
        jdbc.update("DELETE FROM records")
        ingest.processedDir.toFile().deleteRecursively()
        val dir = root.resolve("yangzhou").also { it.createDirectories() }
        dir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        listOf(
            "20261208043232-0016-a6a1a0c3-in.md",
            "20261208043232-0018-a6a1a0c3-out.md",
            "20261208043236-0019-a6a1a0c3-tool.md",
            "20261208043236-0020-a6a1a0c3-wire.md",
            "20261208050000-0007-a6a1a0c3-out.md", // tier=overview 的纯文本回复
        ).forEach { Files.writeString(dir.resolve(it), javaClass.getResource("/fixtures/$it")!!.readText()) }
    }

    @Test
    fun `projects endpoint aggregates by project`() {
        ingest.run()
        val body = rest.getForObject("http://localhost:$port/api/projects", List::class.java)!!
        @Suppress("UNCHECKED_CAST")
        val p = body.first() as Map<String, Any?>
        assertEquals("yangzhou", p["project"])
        assertEquals(1, (p["sessions"] as Number).toInt())
        assertEquals(5, (p["records"] as Number).toInt())
        assertNotNull(p["lastTs"])
        assertTrue((p["cost"] as Number).toDouble() > 0)
    }

    @Test
    fun `sessions endpoint lists session with models in first-seen order`() {
        ingest.run()
        val body = rest.getForObject("http://localhost:$port/api/projects/yangzhou/sessions", List::class.java)!!
        @Suppress("UNCHECKED_CAST")
        val s = body.first() as Map<String, Any?>
        assertEquals("a6a1a0c3", s["sessionHash"])
        assertEquals(2, (s["turns"] as Number).toInt())
        assertEquals(listOf("glm-5.3-flash"), s["models"])
        assertTrue((s["startedAt"] as String) <= (s["endedAt"] as String))
    }

    @Test
    fun `timeline shows the whole turn incl tool loop, detail flagged`() {
        ingest.run()
        val tl = rest.getForObject("http://localhost:$port/api/sessions/a6a1a0c3/timeline", Map::class.java)!!
        @Suppress("UNCHECKED_CAST")
        val turns = tl["turns"] as List<Map<String, Any?>>
        assertEquals(1, turns.size)
        val turn = turns.first()
        @Suppress("UNCHECKED_CAST")
        val messages = turn["messages"] as List<Map<String, Any?>>
        assertEquals(setOf("in", "out", "tool"), messages.map { it["role"] }.toSet())
        assertTrue(messages.any { it["role"] == "tool" && it["tier"] == "detail" && it["toolName"] == "bash" })
        assertTrue(messages.all { it["hasDetail"] == true })
        @Suppress("UNCHECKED_CAST")
        val summary = turn["summary"] as Map<String, Any?>
        assertEquals(1, (summary["tools"] as Number).toInt())
        assertEquals(listOf("glm-5.3-flash"), summary["models"])
        // 最终回复(toolUse 循环结束后的那段话)与工具结果都在中列
        assertTrue(messages.any { (it["body"] as String).contains("fun main") })
        assertTrue((messages.last()["body"] as String).isNotEmpty())
    }

    @Test
    fun `timeline window since filters turns and reports earlier count`() {
        ingest.run()
        val all = rest.getForObject("http://localhost:$port/api/sessions/a6a1a0c3/timeline?all=true", Map::class.java)!!
        assertEquals(1, (all["turns"] as List<*>).size)
        assertEquals(null, all["since"])
        assertEquals(0, (all["earlierTurns"] as Number).toInt())

        // fixture 全在 2026-12-08(UTC,Z 时区按本机日算仍是 12-08)
        val same = rest.getForObject("http://localhost:$port/api/sessions/a6a1a0c3/timeline?since=2026-12-08", Map::class.java)!!
        assertEquals(1, (same["turns"] as List<*>).size)
        assertEquals("2026-12-08", same["since"])
        assertEquals(0, (same["earlierTurns"] as Number).toInt())

        val later = rest.getForObject("http://localhost:$port/api/sessions/a6a1a0c3/timeline?since=2026-12-09", Map::class.java)!!
        assertEquals(0, (later["turns"] as List<*>).size)
        assertEquals(1, (later["earlierTurns"] as Number).toInt())
    }

    @Test
    fun `detail returns full body incl wire payload`() {
        ingest.run()
        val tl = rest.getForObject("http://localhost:$port/api/sessions/a6a1a0c3/timeline", Map::class.java)!!
        @Suppress("UNCHECKED_CAST")
        val turns = tl["turns"] as List<Map<String, Any?>>
        @Suppress("UNCHECKED_CAST")
        val firstMsg = (turns.first()["messages"] as List<Map<String, Any?>>).first()
        val id = (firstMsg["recordId"] as Number).toLong()

        val detail = rest.getForObject("http://localhost:$port/api/records/$id/detail", Map::class.java)!!
        assertEquals("in", detail["role"])
        assertEquals("overview", detail["tier"])
        assertTrue((detail["body"] as String).isNotEmpty())
        assertTrue((detail["fileName"] as String).endsWith("-in.md"))
        // Jackson 会把 Kotlin 的 isError 序列化成 error,前端按 error 读;这条守着契约形状
        assertTrue(detail.containsKey("error"))
        assertTrue(!detail.containsKey("isError"))
    }

    @Test
    fun `third column views render increment by default, request shows the payload, tools lists the turn`() {
        ingest.run()
        val id = jdbc.queryForObject(
            "SELECT id FROM records WHERE role = 'out' AND tier = 'overview'",
            Long::class.java,
        )!!
        val inc = get("/api/records/$id/detail")
        assertEquals("increment", inc["view"])
        assertTrue("Switched to branch" in (inc["viewBody"] as String)) // 这次调用新增的工具结果
        assertTrue("messages" !in (inc["viewBody"] as String)) // 不是 wire 原文

        val req = get("/api/records/$id/detail?view=request")
        assertTrue("\"model\": \"glm-5.3-flash\"" in (req["viewBody"] as String))
        assertNotNull(req["wireRecordId"])

        val tools = get("/api/records/$id/detail?view=tools")["viewBody"] as String
        assertTrue("── tool · bash" in tools)
        assertTrue("── wire" in tools)
        assertTrue("Switched to branch" in tools)
        assertTrue("messages" !in tools) // wire 只留标题,原文不进「工具链」

        val raw = rest.getForObject("http://localhost:$port/api/records/${req["wireRecordId"]}/raw", String::class.java)!!
        assertTrue("messages" in raw)
    }

    private fun get(path: String): Map<String, Any?> =
        rest.getForObject("http://localhost:$port$path", Map::class.java)!!.mapKeys { it.key as String }

    @Test
    fun `project timeline spans sessions and marks turn session hashes`() {
        ingest.run()
        val tl = rest.getForObject("http://localhost:$port/api/projects/yangzhou/timeline", Map::class.java)!!
        @Suppress("UNCHECKED_CAST")
        val turns = tl["turns"] as List<Map<String, Any?>>
        assertEquals("yangzhou", tl["project"])
        assertTrue(turns.isNotEmpty())
        // 多会话混在一张表:session 变化处前端画重启线,轮带自己的 sessionHash
        assertTrue(turns.any { it["sessionHash"] == "a6a1a0c3" })
        assertTrue((tl["earlierTurns"] as Number).toInt() >= 0)
        // 未知项目 404
        val code = runCatching {
            rest.getForEntity("http://localhost:$port/api/projects/deadbeef/timeline", Map::class.java).statusCode
        }.exceptionOrNull().let { (it as? org.springframework.web.client.HttpStatusCodeException)?.statusCode }
        assertEquals(404, code?.value())
    }

    @Test
    fun `unknown session is 404`() {
        ingest.run()
        val code = runCatching {
            rest.getForEntity("http://localhost:$port/api/sessions/deadbeef/timeline", Map::class.java).statusCode
        }.exceptionOrNull().let { (it as? org.springframework.web.client.HttpStatusCodeException)?.statusCode }
        assertEquals(404, code?.value())
    }
}
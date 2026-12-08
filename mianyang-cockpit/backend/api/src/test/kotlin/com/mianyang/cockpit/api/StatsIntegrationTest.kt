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
import kotlin.math.abs
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** W5 验收:统计与 fixture 手算一致(cost 0.00049718 / tokens 241 / 1 轮 / 1 次工具 / 失败率 0)。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class StatsIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-stats")
        private val dbPath: String = Files.createTempFile("cockpit-stats", ".db").toString()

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

    @Suppress("UNCHECKED_CAST")
    private fun stats(query: String = ""): Map<String, Any?> =
        rest.getForObject("http://localhost:$port/api/stats$query", Map::class.java) as Map<String, Any?>

    @Test
    fun `day row matches hand computed fixture numbers`() {
        val body = stats()
        val day = (body["days"] as List<Map<String, Any?>>).single()
        assertEquals("2026-12-08", day["day"])
        assertEquals("yangzhou", day["project"])
        assertTrue(abs((day["cost"] as Number).toDouble() - 0.00049718) < 1e-9)
        assertEquals(241, (day["tokens"] as Number).toInt()) // 180 in + 61 out
        assertEquals(1, (day["turns"] as Number).toInt()) // 仅 1 条 out
        assertEquals(1, (day["toolCalls"] as Number).toInt())
        assertEquals(0.0, (day["errRate"] as Number).toDouble())
    }

    @Test
    fun `model distribution counts only out records`() {
        val body = stats()
        val model = (body["models"] as List<Map<String, Any?>>).single()
        assertEquals("glm-5.3-flash", model["model"])
        assertEquals(1, (model["turns"] as Number).toInt())
        assertEquals(241, (model["tokens"] as Number).toInt())
    }

    @Test
    fun `date range filters`() {
        assertEquals(1, (stats("?from=2026-12-08&to=2026-12-08")["days"] as List<*>).size)
        assertEquals(0, (stats("?from=2026-12-09")["days"] as List<*>).size)
    }
}
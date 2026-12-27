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
            registry.add("spring.datasource.url") { "jdbc:postgresql://localhost:5432/mianyang_test" }
            registry.add("mianyang.session-dir") { root.toString() }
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
        SessionFixture.reset(jdbc)
        SessionFixture.seed(root)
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
        assertTrue(abs((day["cost"] as Number).toDouble() - 0.00099436) < 1e-9)
        assertEquals(482, (day["tokens"] as Number).toInt()) // 2 条 out × (180 in + 61 out)
        assertEquals(2, (day["turns"] as Number).toInt()) // 2 条 out:toolUse + 最终回复
        assertEquals(1, (day["toolCalls"] as Number).toInt())
        assertEquals(0.0, (day["errRate"] as Number).toDouble())
    }

    @Test
    fun `model distribution counts only out records`() {
        val body = stats()
        val model = (body["models"] as List<Map<String, Any?>>).single()
        assertEquals("glm-5.3-flash", model["model"])
        assertEquals(2, (model["turns"] as Number).toInt())
        assertEquals(482, (model["tokens"] as Number).toInt())
    }

    @Test
    fun `date range filters`() {
        assertEquals(1, (stats("?from=2026-12-08&to=2026-12-08")["days"] as List<*>).size)
        assertEquals(0, (stats("?from=2026-12-09")["days"] as List<*>).size)
    }
}
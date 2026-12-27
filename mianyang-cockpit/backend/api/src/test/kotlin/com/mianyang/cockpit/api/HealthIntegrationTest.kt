package com.mianyang.cockpit.api

import java.nio.file.Files
import org.junit.jupiter.api.Test
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.client.RestTemplate
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** W0 验收:integration test 用临时 sqlite 库起全上下文,/api/health 绿。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class HealthIntegrationTest {
    companion object {
        private val dbPath: String = Files.createTempFile("cockpit-test", ".db").toString()

        @DynamicPropertySource
        @JvmStatic
        fun props(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "jdbc:postgresql://localhost:5432/mianyang_test" }
            // 兜底:即使有人删了 test yml,也绝不指向生产 session 目录
            registry.add("mianyang.session-dir") { Files.createTempDirectory("health-empty").toString() }
            registry.add("mianyang.flow-dir") { Files.createTempDirectory("health-empty-flow").toString() }
            registry.add("mianyang.qa-index-file") { Files.createTempFile("health-empty-qa", ".jsonl").toString() }
        }
    }

    @LocalServerPort
    var port: Int = 0

    @Test
    fun healthReturnsOk() {
        val body = RestTemplate().getForEntity("http://localhost:$port/api/health", Map::class.java).body!!
        assertEquals("ok", body["status"])
        assertTrue((body["records"] as Number).toLong() >= 0)
    }
}

/** 回归守卫:测试上下文里定时摄取必须关着(曾有测试把生产目录 md 搬进临时库)。 */
@SpringBootTest
class SchedulerDisabledInTests {
    @org.springframework.beans.factory.annotation.Autowired
    lateinit var scheduler: IngestScheduler

    @Test
    fun `scheduled ingest is off under test config`() {
        kotlin.test.assertFalse(scheduler.enabled)
    }
}

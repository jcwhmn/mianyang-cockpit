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
            registry.add("spring.datasource.url") { "jdbc:sqlite:$dbPath" }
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

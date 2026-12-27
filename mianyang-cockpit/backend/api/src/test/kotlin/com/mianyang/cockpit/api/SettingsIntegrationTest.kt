package com.mianyang.cockpit.api

import java.nio.file.Files
import java.nio.file.Path
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.web.client.HttpClientErrorException
import org.springframework.web.client.RestTemplate
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** MIANYANG-29 验收:GET 生效值 / PUT 校验后原子写 / DELETE 复默认 / 非法不写坏文件。 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SettingsIntegrationTest {
    companion object {
        private val dbPath: String = Files.createTempFile("cockpit-test-settings", ".db").toString()
        private val dir: Path = Files.createTempDirectory("cockpit-settings")
        private val configFile: Path = dir.resolve("auto-model-config.json")

        @DynamicPropertySource
        @JvmStatic
        fun props(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "jdbc:postgresql://localhost:5432/mianyang_test" }
            registry.add("mianyang.session-dir") { Files.createTempDirectory("settings-empty").toString() }
            registry.add("mianyang.flow-dir") { Files.createTempDirectory("settings-flow").toString() }
            registry.add("mianyang.qa-index-file") { Files.createTempFile("settings-qa", ".jsonl").toString() }
            registry.add("mianyang.auto-model-config-file") { configFile.toString() }
        }
    }

    @LocalServerPort
    var port: Int = 0

    private val rest = RestTemplate()

    private fun url(path: String) = "http://localhost:$port$path"

    @Suppress("UNCHECKED_CAST")
    private fun get(): Map<String, Any?> =
        rest.getForEntity(url("/api/settings/auto-model"), Map::class.java).body!! as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun put(json: String): Map<String, Any?> =
        rest.exchange(
            url("/api/settings/auto-model"),
            HttpMethod.PUT,
            HttpEntity(json, HttpHeaders().apply { contentType = MediaType.APPLICATION_JSON }),
            Map::class.java,
        ).body!! as Map<String, Any?>

    @BeforeEach
    fun clean() {
        Files.deleteIfExists(configFile)
    }

    @Test
    fun missingFileReturnsDefaults() {
        val body = get()
        assertEquals(false, body["exists"])
        assertEquals(configFile.toString(), body["path"])
        val config = body["config"] as Map<String, Any?>
        assertEquals(listOf("zai", "agent-plan", "qianfan"), config["chain"])
        assertEquals(18000000, (config["cooldownMs"] as Number).toLong())
    }

    @Test
    fun putWritesAtomicallyAndEchoesBack() {
        val body = put("""{"chain":["agent-plan","zai","qianfan"],"timeWindows":[]}""")
        assertEquals(true, body["exists"])
        val config = body["config"] as Map<String, Any?>
        assertEquals(listOf("agent-plan", "zai", "qianfan"), config["chain"])
        assertTrue(Files.exists(configFile))
        // 只写提交内容,不补默认值(省略字段交给扩展走默认)
        assertTrue(!Files.readString(configFile).contains("neverAutoSelect"))
        assertNull(body["error"])
        // 文件省略的字段:GET 的 config 补成生效值(否则前端表单拿到 undefined)
        assertEquals(listOf("deepseek"), config["neverAutoSelect"])
        assertEquals(18000000, (config["cooldownMs"] as Number).toLong())
        // 显式提交 timeWindows:[] = 取消时段分链(覆盖默认窗口)
        assertEquals(emptyList<Any?>(), config["timeWindows"])
    }

    @Test
    fun invalidConfigIsRejectedAndFileUntouched() {
        put("""{"chain":["zai"]}""")
        val before = Files.readString(configFile)
        val bads =
            listOf(
                """{"timeWindows":[{"from":8,"to":8,"chain":["zai"]}]}""",
                """{"timeWindows":[{"from":-1,"to":8,"chain":["zai"]}]}""",
                """{"timeWindows":[{"from":0,"to":25,"chain":["zai"]}]}""",
                """{"timeWindows":[{"from":0,"to":8,"chain":[]}]}""",
                """{"chain":[]}""",
                """{"chain":"zai"}""",
                """{"cooldownMs":0}""",
                """{"models":{"zai":""}}""",
                """{"neverAutoSelect":[""]}""",
                """[]""",
            )
        for (bad in bads) {
            val e: HttpClientErrorException? =
                try {
                    put(bad)
                    null
                } catch (ex: HttpClientErrorException) {
                    ex
                }
            assertTrue(e != null && e.statusCode.value() == 400, "应 400:$bad")
            assertEquals(before, Files.readString(configFile), "文件不得被改:$bad")
        }
    }

    @Test
    fun putBacksUpPreviousFile() {
        put("""{"chain":["zai"]}""")
        val first = Files.readString(configFile)
        put("""{"chain":["qianfan","zai"]}""")
        val bak = Path.of("$configFile.bak")
        assertTrue(Files.exists(bak), "写前必须留 .bak")
        assertEquals(first, Files.readString(bak))
        assertTrue(Files.readString(configFile).contains("qianfan"))
        // 再写一次:.bak 跟到上一版
        put("""{"chain":["zai","qianfan"]}""")
        assertTrue(Files.readString(bak).contains("qianfan"))
        assertTrue(!Files.readString(bak).contains("0-8"))
    }

    @Test
    fun deleteRestoresDefaults() {
        put("""{"chain":["agent-plan"],"timeWindows":[]}""")
        val body = rest.exchange(url("/api/settings/auto-model"), HttpMethod.DELETE, null, Map::class.java).body!! as Map<String, Any?>
        assertEquals(false, body["exists"])
        assertTrue(!Files.exists(configFile))
        val config = body["config"] as Map<String, Any?>
        assertEquals(listOf("zai", "agent-plan", "qianfan"), config["chain"])
    }

    @Test
    fun partialModelsAreMergedWithDefaults() {
        put("""{"models":{"zai":"glm-5.4"}}""")
        val body = get()
        val config = body["config"] as Map<String, Any?>
        val models = config["models"] as Map<String, Any?>
        assertEquals("glm-5.4", models["zai"])
        assertEquals("deepseek-v4.1-flash", models["qianfan"])
        assertEquals(listOf("zai", "agent-plan", "qianfan"), config["chain"])
    }

    @Test
    fun brokenFileFallsBackWithError() {
        Files.writeString(configFile, "{not json")
        val body = get()
        assertEquals(true, body["exists"])
        assertTrue(body["error"] != null)
        val config = body["config"] as Map<String, Any?>
        assertEquals(listOf("zai", "agent-plan", "qianfan"), config["chain"])
    }
}

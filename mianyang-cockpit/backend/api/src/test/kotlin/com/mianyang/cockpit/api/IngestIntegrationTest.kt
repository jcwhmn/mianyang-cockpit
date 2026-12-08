package com.mianyang.cockpit.api

import com.mianyang.cockpit.persistence.RecordRepository
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import java.time.Instant
import java.time.temporal.ChronoUnit
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import kotlin.io.path.createDirectories
import kotlin.io.path.exists
import kotlin.io.path.listDirectoryEntries
import kotlin.io.path.name
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** W1 验收:真实 fixture 目录 → 摄取入库 → 移入 .processed/;幂等;v1 拒收;30 天清理。 */
@SpringBootTest
class IngestIntegrationTest {
    companion object {
        private val root: Path = Files.createTempDirectory("mianyang-ingest")
        private val dbPath: String = Files.createTempFile("cockpit-ingest", ".db").toString()

        @DynamicPropertySource
        @JvmStatic
        fun props(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "jdbc:sqlite:$dbPath" }
            registry.add("mianyang.record-dir") { root.toString() }
            registry.add("mianyang.ingest.interval-ms") { "3600000" } // 测试里不让定时任务插手
        }
    }

    @Autowired
    lateinit var ingest: IngestService

    @Autowired
    lateinit var repo: RecordRepository

    @Autowired
    lateinit var jdbc: org.springframework.jdbc.core.JdbcTemplate

    private val projectDir: Path = root.resolve("yangzhou")

    @BeforeEach
    fun seed() {
        projectDir.createDirectories()
        projectDir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        ingest.processedDir.toFile().mkdirs()
        ingest.processedDir.listDirectoryEntries("*.md").forEach { it.toFile().delete() }
        jdbc.update("DELETE FROM records") // 同一临时库跨测试复用,先清干净
        fixtures.forEach { (name, body) ->
            Files.writeString(projectDir.resolve(name), body)
        }
    }

    private val fixtures: Map<String, String> by lazy {
        listOf(
            "20261208043232-0016-a6a1a0c3-in.md",
            "20261208043232-0018-a6a1a0c3-out.md",
            "20261208043236-0019-a6a1a0c3-tool.md",
            "20261207193909-d3ac-in.md", // v1 遗留 → Rejected
        ).associateWith { RecordParserFixtures.read(it) }
    }

    @Test
    fun `ingests valid records, moves files, rejects v1`() {
        val report = ingest.run()

        assertEquals(3, report.ingested)
        assertEquals(1, report.rejected.size)
        assertTrue(report.rejected.first().contains("legacy-v1"))
        assertEquals(3, repo.count())

        // 合法文件已移入 .processed/,v1 留在原地
        assertEquals(3, ingest.processedDir.listDirectoryEntries("*.md").size)
        assertTrue(projectDir.resolve("20261207193909-d3ac-in.md").exists())

        // 时间线所需字段落库正确
        assertEquals("in", repo.roleOf("20261208043232-0016-a6a1a0c3-in.md"))
        assertEquals("a6a1a0c3", repo.sessionHashOf("20261208043232-0016-a6a1a0c3-in.md"))
    }

    @Test
    fun `second run is idempotent`() {
        ingest.run()
        val second = ingest.run()
        assertEquals(0, second.ingested)
        assertEquals(3, repo.count()) // 没有重复入库
    }

    @Test
    fun `already-known file present again is skipped and moved`() {
        ingest.run()
        // 模拟 recorder 重写同一文件(同名)
        Files.writeString(projectDir.resolve("20261208043232-0016-a6a1a0c3-in.md"), fixtures.getValue("20261208043232-0016-a6a1a0c3-in.md"))
        val report = ingest.run()
        assertEquals(0, report.ingested)
        assertEquals(1, report.skipped)
        assertEquals(3, repo.count())
    }

    @Test
    fun `purges processed files older than 30 days only`() {
        ingest.run()
        val processed = ingest.processedDir.listDirectoryEntries("*.md").toList()
        assertEquals(3, processed.size)
        val old = processed.first()
        Files.setLastModifiedTime(old, FileTime.from(Instant.now().minus(31, ChronoUnit.DAYS)))

        val purged = ingest.purgeProcessed()

        assertEquals(1, purged)
        assertTrue(!old.exists())
        assertEquals(2, ingest.processedDir.listDirectoryEntries("*.md").size)
    }
}

private fun RecordRepository.roleOf(fileName: String): Any? = findByFileName(fileName)["role"]

private fun RecordRepository.sessionHashOf(fileName: String): Any? = findByFileName(fileName)["session_hash"]

private object RecordParserFixtures {
    fun read(name: String): String = RecordParserFixtures::class.java.getResource("/fixtures/$name")!!.readText()
}
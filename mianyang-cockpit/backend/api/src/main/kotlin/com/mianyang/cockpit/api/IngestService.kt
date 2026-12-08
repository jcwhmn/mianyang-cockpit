package com.mianyang.cockpit.api

import com.mianyang.cockpit.domain.ParseResult
import com.mianyang.cockpit.domain.RecordParser
import com.mianyang.cockpit.persistence.RecordRepository
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.io.path.isDirectory
import kotlin.io.path.listDirectoryEntries
import kotlin.io.path.name
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate

/**
 * 摄取管线(架构文档 §3):扫描 → 解析 → 校验 → 单事务入库 → 移入 .processed/。
 * 幂等键 = 文件名;失败文件原地不动等下轮。ADR-003:缓冲 30 天后真删。
 */
@Service
class IngestService(
    private val repo: RecordRepository,
    private val tx: TransactionTemplate,
    @Value("\${mianyang.record-dir:D:/data/mianyang}") private val recordDir: String,
) {
    private val log = LoggerFactory.getLogger(javaClass)
    val processedDir: Path = Path.of(recordDir, ".processed")

    data class Report(val ingested: Int, val skipped: Int, val rejected: List<String>, val purged: Int)

    @Scheduled(fixedDelayString = "\${mianyang.ingest.interval-ms:5000}")
    fun scheduled() {
        runCatching { run() }.onFailure { log.warn("ingest round failed", it) }
    }

    fun run(): Report {
        Files.createDirectories(processedDir)
        var ingested = 0
        var skipped = 0
        val rejected = mutableListOf<String>()
        val root = Path.of(recordDir)
        if (root.isDirectory()) {
            root.listDirectoryEntries()
                .filter { it.isDirectory() && !it.name.startsWith(".") }
                .forEach { projectDir ->
                    projectDir.listDirectoryEntries("*.md").forEach { file ->
                        when (val outcome = ingestFile(file)) {
                            Ingested -> ingested++
                            AlreadyKnown -> skipped++
                            is Reject -> rejected += "${file.name}: ${outcome.reason}"
                        }
                    }
                }
        }
        val purged = purgeProcessed()
        return Report(ingested, skipped, rejected, purged)
    }

    private sealed interface Outcome
    private data object Ingested : Outcome
    private data object AlreadyKnown : Outcome
    private data class Reject(val reason: String) : Outcome

    private fun ingestFile(file: Path): Outcome {
        val name = file.name
        if (repo.existsByFileName(name)) {
            moveToProcessed(file)
            return AlreadyKnown
        }
        when (val parsed = RecordParser.parse(name, Files.readString(file))) {
            is ParseResult.Rejected -> {
                log.warn("ingest rejected {}: {}", name, parsed.reason)
                return Reject(parsed.reason)
            }
            is ParseResult.Ok -> {
                val id = tx.execute { repo.insert(parsed.record) }
                log.info("ingested {} (id={})", name, id)
                moveToProcessed(file)
                return Ingested
            }
        }
    }

    private fun moveToProcessed(file: Path) {
        val target = processedDir.resolve(file.name)
        runCatching { Files.move(file, target, StandardCopyOption.REPLACE_EXISTING) }
            .onFailure { log.warn("move to .processed failed for {} (retry next round)", file.name, it) }
    }

    /** 30 天缓冲后真删(ADR-003)。 */
    fun purgeProcessed(): Int {
        if (!processedDir.isDirectory()) return 0
        val cutoff = Instant.now().minus(30, ChronoUnit.DAYS)
        var n = 0
        processedDir.listDirectoryEntries("*.md").forEach { f ->
            if (Files.getLastModifiedTime(f).toInstant().isBefore(cutoff) && runCatching { Files.delete(f) }.isSuccess) n++
        }
        return n
    }
}
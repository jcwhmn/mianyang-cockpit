package com.mianyang.cockpit.api

import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import com.mianyang.cockpit.domain.ParsedRecord
import com.mianyang.cockpit.domain.RecordParser
import com.mianyang.cockpit.persistence.RecordRepository
import com.mianyang.cockpit.persistence.SessionRepository
import com.mianyang.cockpit.persistence.SessionRow
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import kotlin.io.path.isDirectory
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate

/**
 * 摄取管线(MIANYANG-20 / 设计 §20.4):pi session JSONL 增量 tail → records 投影 + 分层表。
 * 按 (path, byte offset) 幂等;同一 session 续写只读新增完整行。md 不再消费(旧数据保留不删)。
 * 另三路:flow actions.jsonl、qa index.jsonl、cycle.jsonl(MIANYANG-35) → 供按票聚合时间线/引擎周期页。
 */
@Service
class IngestService(
    private val repo: RecordRepository,
    private val sessions: SessionRepository,
    private val tx: TransactionTemplate,
    @Value("\${mianyang.session-dir:\${user.home}/.pi/agent/sessions}") private val sessionDir: String,
    @Value("\${mianyang.qa-index-file:D:/code/yangzhou-qa/.qa-runs/index.jsonl}") private val qaIndexFile: String,
    @Value("\${mianyang.flow-dir:D:/data/mianyang/flow}") private val flowDir: String,
    @Value("\${mianyang.ingest.blob-threshold:4096}") private val blobThreshold: Int,
) {
    private val log = LoggerFactory.getLogger(javaClass)
    private val mapper = ObjectMapper()
    private val stampFmt = DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC)

    data class Report(
        val ingested: Int,
        val skipped: Int,
        val rejected: List<String>,
        val purged: Int = 0,
        val sessions: Int = 0,
        val messages: Int = 0,
        val blocks: Int = 0,
        val toolCalls: Int = 0,
        val usage: Int = 0,
        val flowActions: Int = 0,
        val qaRuns: Int = 0,
        val engineCycles: Int = 0,
        val ms: Long = 0,
    )

    private data class Counts(
        var records: Int = 0,
        var sessions: Int = 0,
        var messages: Int = 0,
        var blocks: Int = 0,
        var toolCalls: Int = 0,
        var usage: Int = 0,
        var flowActions: Int = 0,
        var qaRuns: Int = 0,
        var engineCycles: Int = 0,
        var rejected: MutableList<String> = mutableListOf(),
    ) {
        fun add(other: Counts) {
            records += other.records
            sessions += other.sessions
            messages += other.messages
            blocks += other.blocks
            toolCalls += other.toolCalls
            usage += other.usage
            flowActions += other.flowActions
            qaRuns += other.qaRuns
            engineCycles += other.engineCycles
            rejected += other.rejected
        }
    }

    private data class LineChunk(val startOffset: Long, val text: String)

    fun run(): Report {
        val started = System.currentTimeMillis()
        val total = Counts()
        val sessionRoot = Path.of(sessionDir)
        var fileCount = 0
        if (sessionRoot.isDirectory()) {
            Files.list(sessionRoot).use { dirs ->
                dirs.filter { Files.isDirectory(it) }.sorted().toList().forEach { dir ->
                    Files.list(dir).use { files ->
                        files.filter { it.fileName.toString().endsWith(".jsonl") }.sorted().toList().forEach { file ->
                            runCatching { tx.execute { ingestSessionFile(file, total) } }
                                .onFailure { total.rejected += "${file.fileName}: ${it.message}" }
                            fileCount++
                            if (fileCount % 100 == 0) {
                                log.info("session ingest progress files={} records={}", fileCount, total.records)
                            }
                        }
                    }
                }
            }
        }
        val flowRoot = Path.of(flowDir)
        val flowFiles = mutableListOf<Path>()
        val cycleFiles = mutableListOf<Pair<String, Path>>()
        if (flowRoot.isDirectory()) {
            Files.list(flowRoot).use { dirs ->
                dirs.forEach { d ->
                    if (Files.isDirectory(d)) {
                        val f = d.resolve("actions.jsonl")
                        if (Files.isRegularFile(f)) flowFiles.add(f)
                        val c = d.resolve("cycle.jsonl")
                        if (Files.isRegularFile(c)) cycleFiles.add(d.fileName.toString() to c)
                    }
                }
            }
            val direct = flowRoot.resolve("actions.jsonl")
            if (Files.isRegularFile(direct)) flowFiles.add(direct)
        }
        flowFiles.forEach { file ->
            runCatching { tx.execute { ingestFlowFile(file, total) } }
                .onFailure { total.rejected += "${file.fileName}: ${it.message}" }
        }
        cycleFiles.forEach { (project, file) ->
            runCatching { tx.execute { ingestCycleFile(file, project, total) } }
                .onFailure { total.rejected += "${file.fileName}: ${it.message}" }
        }
        val qaFile = Path.of(qaIndexFile)
        if (Files.isRegularFile(qaFile)) {
            runCatching { tx.execute { ingestQaFile(qaFile, total) } }
                .onFailure { total.rejected += "${qaFile.fileName}: ${it.message}" }
        }
        val ms = System.currentTimeMillis() - started
        return Report(
            ingested = total.records, skipped = total.messages, rejected = total.rejected, purged = 0,
            sessions = total.sessions, messages = total.messages, blocks = total.blocks,
            toolCalls = total.toolCalls, usage = total.usage, flowActions = total.flowActions,
            qaRuns = total.qaRuns, engineCycles = total.engineCycles, ms = ms,
        )
    }

    private fun ingestSessionFile(file: Path, counts: Counts) {
        val fileKey = file.toString()
        val oldOffset = sessions.offsetOf(fileKey)
        val (lines, newOffset) = readNewLines(file, oldOffset)
        if (lines.isEmpty()) {
            if (newOffset != oldOffset) sessions.setOffset(fileKey, newOffset, nowIso())
            return
        }
        val fileSessionId = file.fileName.toString().substringAfterLast('_').removeSuffix(".jsonl")
        var ctx = sessions.findSession(fileSessionId)
        var sessionId = ctx?.sessionId ?: fileSessionId
        var cwd = ctx?.cwd
        var project = ctx?.project ?: projectFromDir(file.parent.fileName.toString())
        var ticket = ctx?.ticket ?: ticketOf(sessionId)
        var sessionHash = ctx?.sessionHash ?: RecordParser.sha1Prefix(sessionId)
        var seq = repo.maxSeqForSession(sessionHash) + 1
        var turnKey = repo.lastInFileName(sessionHash)?.removeSuffix(".md")

        // 新 session:确保 sessions 表有行(后续 header 行会更新 started_at)
        if (ctx == null) {
            val now = nowIso()
            sessions.upsertSession(SessionRow(sessionId, sessionHash, project, cwd, ticket, null, now))
            counts.sessions++
        }

        for (chunk in lines) {
            val line = chunk.text
            if (line.isBlank()) continue
            val node = runCatching { mapper.readTree(line) }.getOrElse {
                counts.rejected += "${file.fileName}@${chunk.startOffset}: bad-json"
                continue
            }
            when (node.path("type").asText()) {
                "session" -> {
                    val id = node.path("id").asText().ifBlank { sessionId }
                    if (id != sessionId) {
                        sessionId = id
                        sessionHash = RecordParser.sha1Prefix(id)
                        ticket = ticketOf(id)
                        seq = repo.maxSeqForSession(sessionHash) + 1
                        turnKey = repo.lastInFileName(sessionHash)?.removeSuffix(".md")
                    }
                    cwd = node.path("cwd").asText().takeIf { it.isNotBlank() } ?: cwd
                    project = projectKey(cwd)
                    val ts = normalizeTs(node.path("timestamp").asText())
                    val existing = sessions.findSession(sessionId)
                    sessions.upsertSession(
                        SessionRow(
                            sessionId = sessionId, sessionHash = sessionHash, project = project, cwd = cwd,
                            ticket = ticket, startedAt = existing?.startedAt ?: ts, updatedAt = ts,
                        ),
                    )
                    if (existing == null) counts.sessions++
                }
                "message" -> {
                    val msg = node.path("message")
                    if (msg.isMissingNode) continue
                    val role = msg.path("role").asText()
                    val ts = normalizeTs(node.path("timestamp").asText().ifBlank { msg.path("timestamp").asText() })
                    val entryId = node.path("id").asText().takeIf { it.isNotBlank() }
                    val parentId = node.path("parentId").asText().takeIf { it.isNotBlank() }
                    val recordSeq = seq
                    when (role) {
                        "system" -> {
                            val body = systemBody(msg)
                            val hash = sha1Hex(body).take(12)
                            val fileName = fileName(ts, recordSeq, sessionHash, "sys")
                            val msgRow = insertLayerMessage(
                                sessionId, recordSeq, entryId, parentId, role, ts, null, null, null, null, null,
                                null, body.length.toLong(), turnKey,
                            )
                            counts.messages++
                            storeTextBlock(msgRow, 0, "system", body, counts)
                            if (!repo.hasSysContentHash(sessionHash, hash)) {
                                val (stored, blobId) = capBody(body, "system")
                                insertRecord(
                                    ParsedRecord(
                                        fileName = fileName, sessionHash = sessionHash, project = project, cwd = cwd,
                                        ts = ts, seq = recordSeq, role = "sys", tier = "detail", parent = null,
                                        turn = turnKey, source = "pi-session", provider = null, model = null,
                                        stopReason = null, tokensIn = null, tokensOut = null, tokensJson = null,
                                        cost = null, thinkingLevel = null, toolName = null, toolCallId = null,
                                        isError = null, images = null, chars = body.length.toLong(),
                                        contentHash = hash, extraJson = null, body = stored,
                                    ),
                                    ticket, blobId, counts,
                                )
                            }
                        }
                        "user" -> {
                            val text = textBlocks(msg)
                            val images = blocks(msg, "image").size.toLong()
                            val fileName = fileName(ts, recordSeq, sessionHash, "in")
                            val thisTurn = fileName.removeSuffix(".md")
                            turnKey = thisTurn
                            val msgRow = insertLayerMessage(
                                sessionId, recordSeq, entryId, parentId, role, ts, null, null, null, null, null,
                                null, text.length.toLong(), thisTurn,
                            )
                            counts.messages++
                            storeContentBlocks(msgRow, msg, "user", counts)
                            val (stored, blobId) = capBody(text, "user")
                            insertRecord(
                                ParsedRecord(
                                    fileName = fileName, sessionHash = sessionHash, project = project, cwd = cwd,
                                    ts = ts, seq = recordSeq, role = "in", tier = "overview", parent = null,
                                    turn = null, source = "pi-session", provider = null, model = null,
                                    stopReason = null, tokensIn = null, tokensOut = null, tokensJson = null,
                                    cost = null, thinkingLevel = null, toolName = null, toolCallId = null,
                                    isError = null, images = images, chars = text.length.toLong(),
                                    contentHash = null, extraJson = null, body = stored,
                                ),
                                ticket, blobId, counts,
                            )
                        }
                        "assistant" -> {
                            val usageNode = msg.path("usage")
                            val tokens = mapOf(
                                "input" to (usageNode.path("input").asLongOrNull() ?: 0L),
                                "output" to (usageNode.path("output").asLongOrNull() ?: 0L),
                                "cache_read" to (usageNode.path("cacheRead").asLongOrNull() ?: 0L),
                                "cache_write" to (usageNode.path("cacheWrite").asLongOrNull() ?: 0L),
                            )
                            val costTotal = usageNode.path("cost").path("total").doubleOrNull()
                            val text = textBlocks(msg)
                            val thinking = textOfBlocks(msg, "thinking", "thinking")
                            val calls = blocks(msg, "toolCall").map {
                                val name = it.path("name").asText()
                                val args = it.path("arguments").toString().ifBlank { "{}" }
                                "$name $args"
                            }
                            val detail = thinking.isNotBlank() || calls.isNotEmpty()
                            val parts = mutableListOf<String>()
                            if (text.isNotBlank()) parts += text
                            if (thinking.isNotBlank()) parts += "### thinking\n\n$thinking"
                            if (calls.isNotEmpty()) parts += "### tool calls\n\n" + calls.joinToString("\n")
                            val body = parts.joinToString("\n\n")
                            val provider = msg.path("provider").asText().takeIf { it.isNotBlank() }
                            val model = msg.path("model").asText().takeIf { it.isNotBlank() }
                            val stopReason = msg.path("stopReason").asText().takeIf { it.isNotBlank() }
                            val thinkingLevel = msg.path("thinkingLevel").asText().takeIf { it.isNotBlank() }
                            val msgRow = insertLayerMessage(
                                sessionId, recordSeq, entryId, parentId, role, ts, model, provider, stopReason,
                                null, null, null, body.length.toLong(), turnKey,
                            )
                            counts.messages++
                            storeContentBlocks(msgRow, msg, "assistant", counts)
                            blocks(msg, "toolCall").forEach { block ->
                                val name = block.path("name").asText().takeIf { it.isNotBlank() }
                                val callId = block.path("id").asText().takeIf { it.isNotBlank() }
                                val args = block.path("arguments").toString()
                                sessions.insertToolCall(sessionId, msgRow, callId, name, args)
                                counts.toolCalls++
                            }
                            if (usageNode.isObject) {
                                val costJson = usageNode.path("cost").takeIf { it.isObject }?.toString()
                                sessions.insertUsage(
                                    msgRow, tokens["input"], tokens["output"], tokens["cache_read"],
                                    tokens["cache_write"], usageNode.path("reasoning").asLongOrNull(),
                                    usageNode.path("totalTokens").asLongOrNull(), costJson, costTotal,
                                )
                                counts.usage++
                            }
                            if (body.isNotBlank()) {
                                val fileName = fileName(ts, recordSeq, sessionHash, "out")
                                val (stored, blobId) = capBody(body, "assistant")
                                val tokensJson = """{"input":${tokens["input"]},"output":${tokens["output"]},"cache_read":${tokens["cache_read"]},"cache_write":${tokens["cache_write"]}}"""
                                val extra = if (calls.isNotEmpty()) """{"tool_calls":${calls.size}}""" else null
                                insertRecord(
                                    ParsedRecord(
                                        fileName = fileName, sessionHash = sessionHash, project = project, cwd = cwd,
                                        ts = ts, seq = recordSeq, role = "out",
                                        tier = if (detail) "detail" else "overview", parent = null,
                                        turn = turnKey, source = "pi-session", provider = provider, model = model,
                                        stopReason = stopReason, tokensIn = tokens["input"], tokensOut = tokens["output"],
                                        tokensJson = tokensJson, cost = costTotal, thinkingLevel = thinkingLevel,
                                        toolName = null, toolCallId = null, isError = null, images = null,
                                        chars = body.length.toLong(), contentHash = null, extraJson = extra,
                                        body = stored,
                                    ),
                                    ticket, blobId, counts,
                                )
                            }
                        }
                        "toolResult" -> {
                            val text = textBlocks(msg)
                            val images = blocks(msg, "image")
                            val body = listOfNotNull(
                                text.takeIf { it.isNotBlank() },
                                if (images.isNotEmpty()) images.joinToString("\n") { "(image)" } else null,
                            ).joinToString("\n\n")
                            val toolName = msg.path("toolName").asText().takeIf { it.isNotBlank() }
                            val callId = msg.path("toolCallId").asText().takeIf { it.isNotBlank() }
                            val isError = if (msg.has("isError")) msg.path("isError").asBoolean() else null
                            val msgRow = insertLayerMessage(
                                sessionId, recordSeq, entryId, parentId, role, ts, null, null, null,
                                toolName, callId, isError, body.length.toLong(), turnKey,
                            )
                            counts.messages++
                            storeContentBlocks(msgRow, msg, "toolResult", counts)
                            val (stored, blobId) = capBody(body, "tool_result")
                            sessions.completeToolCall(callId, msgRow, isError, body.length.toLong(), blobId)
                            val fileName = fileName(ts, recordSeq, sessionHash, "tool")
                            insertRecord(
                                ParsedRecord(
                                    fileName = fileName, sessionHash = sessionHash, project = project, cwd = cwd,
                                    ts = ts, seq = recordSeq, role = "tool", tier = "detail", parent = null,
                                    turn = turnKey, source = "pi-session", provider = null, model = null,
                                    stopReason = null, tokensIn = null, tokensOut = null, tokensJson = null,
                                    cost = null, thinkingLevel = null, toolName = toolName, toolCallId = callId,
                                    isError = isError, images = images.size.toLong().takeIf { it > 0 },
                                    chars = body.length.toLong(), contentHash = null, extraJson = null,
                                    body = stored,
                                ),
                                ticket, blobId, counts,
                            )
                        }
                        else -> { /* 未知 role 忽略 */ }
                    }
                    seq++
                }
                else -> { /* session_info / model_change / thinking_level_change / context_edit 忽略 */ }
            }
        }
        sessions.setOffset(fileKey, newOffset, nowIso())
        log.debug("ingested session file {} lines={} offset={}->{}", file.fileName, lines.size, oldOffset, newOffset)
    }

    private fun insertRecord(r: ParsedRecord, ticket: String?, blobId: Long?, counts: Counts) {
        repo.insert(r, ticket, blobId)
        counts.records++
    }

    private fun insertLayerMessage(
        sessionId: String, seq: Long, entryId: String?, parentId: String?, role: String, ts: String,
        model: String?, provider: String?, stopReason: String?, toolName: String?, toolCallId: String?,
        isError: Boolean?, chars: Long?, turnKey: String?,
    ): Long = sessions.insertMessage(
        sessionId, seq, entryId, parentId, role, ts, model, provider, stopReason, toolName, toolCallId,
        isError, chars, turnKey,
    )

    private fun storeContentBlocks(messageRowId: Long, msg: JsonNode, role: String, counts: Counts) {
        val content = msg.path("content")
        var idx = 0
        if (content.isArray) {
            for (block in content) {
                val kind = block.path("type").asText("text")
                when (kind) {
                    "text" -> storeTextBlock(messageRowId, idx, if (role == "toolResult") "tool_result" else "text", block.path("text").asText(), counts)
                    "thinking" -> storeTextBlock(messageRowId, idx, "thinking", block.path("thinking").asText(), counts)
                    "toolCall" -> {
                        val name = block.path("name").asText().takeIf { it.isNotBlank() }
                        val callId = block.path("id").asText().takeIf { it.isNotBlank() }
                        val args = block.path("arguments").toString()
                        sessions.insertBlock(messageRowId, idx, "toolCall", null, name, callId, args, null, args.length, null)
                        counts.blocks++
                    }
                    "image" -> {
                        val raw = block.toString()
                        val blobId = sessions.insertBlob("image", "application/octet-stream", raw.length, raw)
                        sessions.insertBlock(messageRowId, idx, "image", null, null, null, null, "application/octet-stream", raw.length, blobId)
                        counts.blocks++
                    }
                    else -> {
                        val raw = block.toString()
                        val stored = if (raw.length > blobThreshold) raw.take(blobThreshold) else raw
                        sessions.insertBlock(messageRowId, idx, kind, stored, null, null, null, null, raw.length, null)
                        counts.blocks++
                    }
                }
                idx++
            }
        } else if (content.isTextual) {
            storeTextBlock(messageRowId, idx, if (role == "user") "text" else "tool_result", content.asText(), counts)
        }
    }

    private fun storeTextBlock(messageRowId: Long, idx: Int, kind: String, raw: String, counts: Counts) {
        // 全文大块由 records/large_blobs 存(按需取);分层 block 只存预览,避免重复占盘
        val stored = if (raw.length > blobThreshold) {
            raw.take(blobThreshold) + "\n\n[truncated ${raw.length - blobThreshold} chars]"
        } else {
            raw
        }
        sessions.insertBlock(messageRowId, idx, kind, stored, null, null, null, null, raw.length, null)
        counts.blocks++
    }

    private fun capBody(raw: String, kind: String): Pair<String, Long?> {
        if (raw.length <= blobThreshold) return raw to null
        val blobId = sessions.insertBlob(kind, "text/plain", raw.length, raw)
        val stored = raw.take(blobThreshold) + "\n\n[truncated ${raw.length - blobThreshold} chars]"
        return stored to blobId
    }

    private fun ingestFlowFile(file: Path, counts: Counts) {
        val fileKey = file.toString()
        val oldOffset = sessions.offsetOf(fileKey)
        val (lines, newOffset) = readNewLines(file, oldOffset)
        for (chunk in lines) {
            if (chunk.text.isBlank()) continue
            val node = runCatching { mapper.readTree(chunk.text) }.getOrNull()
            if (node == null || !node.isObject) {
                counts.rejected += "${file.fileName}@${chunk.startOffset}: bad-json"
                continue
            }
            val inserted = sessions.insertFlowAction(
                sourceFile = fileKey, sourceOffset = chunk.startOffset,
                at = node.path("at").asText().takeIf { it.isNotBlank() && !node.path("at").isMissingNode },
                ticket = node.path("ticket").asText().takeIf { it.isNotBlank() },
                action = node.path("action").asText().takeIf { it.isNotBlank() },
                tier = node.path("tier").asText().takeIf { it.isNotBlank() },
                key = node.path("key").asText().takeIf { it.isNotBlank() },
                ms = node.path("ms").asLongOrNull(),
                result = node.path("result").asText().takeIf { it.isNotBlank() },
                revert = node.path("revert").asText().takeIf { it.isNotBlank() },
                rawJson = chunk.text,
            )
            if (inserted) counts.flowActions++
        }
        sessions.setOffset(fileKey, newOffset, nowIso())
    }

    private fun ingestCycleFile(file: Path, project: String, counts: Counts) {
        val fileKey = file.toString()
        val oldOffset = sessions.offsetOf(fileKey)
        val (lines, newOffset) = readNewLines(file, oldOffset)
        for (chunk in lines) {
            if (chunk.text.isBlank()) continue
            val node = runCatching { mapper.readTree(chunk.text) }.getOrNull()
            if (node == null || !node.isObject) {
                counts.rejected += "${file.fileName}@${chunk.startOffset}: bad-json"
                continue
            }
            val findings = node.path("findings")
            // MIANYANG-35:整行原文超阈值 → 入 large_blobs(raw_json 留 null + blob_id),派生摘要列照写
            val (rawJson, blobId) = if (chunk.text.length > blobThreshold) {
                null to sessions.insertBlob("engine-cycle", "application/json", chunk.text.length, chunk.text)
            } else {
                chunk.text to null
            }
            val inserted = sessions.insertEngineCycle(
                sourceFile = fileKey, sourceOffset = chunk.startOffset, project = project,
                ts = node.path("ts").asText().takeIf { it.isNotBlank() && !node.path("ts").isMissingNode },
                ms = node.path("ms").asLongOrNull(),
                tickets = node.path("tickets").asLongOrNull(),
                board = node.path("board").asLongOrNull(),
                backlog = node.path("backlog").asLongOrNull(),
                findingsTotal = findings.path("total").asLongOrNull(),
                findingsBySubstateJson = jsonField(findings.path("bySubstate")),
                executedJson = jsonField(node.path("executed")),
                planned = node.path("planned").asLongOrNull(),
                cardsJson = jsonField(node.path("cards")),
                receiptsJson = jsonField(node.path("receipts")),
                signalsJson = jsonField(node.path("signals")),
                wokenJson = jsonField(node.path("woken")),
                warningsJson = jsonField(node.path("warnings")),
                rawJson = rawJson, blobId = blobId,
            )
            if (inserted) counts.engineCycles++
        }
        sessions.setOffset(fileKey, newOffset, nowIso())
    }
    private fun jsonField(node: JsonNode): String? =
        if (node.isMissingNode || node.isNull) null else node.toString()
    private fun ingestQaFile(file: Path, counts: Counts) {
        val fileKey = file.toString()
        val oldOffset = sessions.offsetOf(fileKey)
        val (lines, newOffset) = readNewLines(file, oldOffset)
        for (chunk in lines) {
            if (chunk.text.isBlank()) continue
            val node = runCatching { mapper.readTree(chunk.text) }.getOrNull()
            if (node == null || !node.isObject) {
                counts.rejected += "${file.fileName}@${chunk.startOffset}: bad-json"
                continue
            }
            val ticket = node.path("ticket").asText().takeIf { it.isNotBlank() }
            val run = node.path("run").asText().takeIf { it.isNotBlank() }
            if (ticket == null || run == null) {
                counts.rejected += "${file.fileName}@${chunk.startOffset}: missing-ticket-or-run"
                continue
            }
            val inserted = sessions.insertQaRun(
                ticket = ticket, run = run,
                headSha = node.path("headSha").asText().takeIf { it.isNotBlank() },
                rework = node.path("rework").asBoolean(false),
                verdict = node.path("verdict").asText().takeIf { it.isNotBlank() },
                buildMs = node.path("buildMs").asLongOrNull(),
                e2eMs = node.path("e2eMs").asLongOrNull(),
                env = node.path("env").asBoolean(false),
                failuresJson = node.path("failures").takeIf { !it.isMissingNode }?.toString(),
                rawJson = chunk.text,
                ts = qaTs(run),
            )
            if (inserted) counts.qaRuns++
        }
        sessions.setOffset(fileKey, newOffset, nowIso())
    }

    private fun readNewLines(file: Path, offset: Long): Pair<List<LineChunk>, Long> {
        val len = Files.size(file)
        if (len <= 0) return emptyList<LineChunk>() to 0L
        val start = if (offset > len) 0L else offset
        if (start >= len) return emptyList<LineChunk>() to start
        RandomAccessFile(file.toFile(), "r").use { raf ->
            raf.seek(start)
            val bytes = ByteArray((len - start).toInt())
            raf.readFully(bytes)
            var lastNl = -1
            for (i in bytes.indices) if (bytes[i] == '\n'.code.toByte()) lastNl = i
            if (lastNl < 0) return emptyList<LineChunk>() to start
            val out = mutableListOf<LineChunk>()
            var lineStart = 0
            for (i in 0..lastNl) {
                if (bytes[i] == '\n'.code.toByte()) {
                    val raw = String(bytes, lineStart, i - lineStart, Charsets.UTF_8).trimEnd('\r')
                    out += LineChunk(start + lineStart, raw)
                    lineStart = i + 1
                }
            }
            return out to (start + lastNl + 1)
        }
    }

    private fun blocks(msg: JsonNode, type: String): List<JsonNode> {
        val content = msg.path("content")
        return if (content.isArray) content.filter { it.path("type").asText() == type } else emptyList()
    }

    private fun textBlocks(msg: JsonNode): String {
        val content = msg.path("content")
        if (content.isTextual) return content.asText()
        return blocks(msg, "text").joinToString("\n\n") { it.path("text").asText() }
    }

    private fun textOfBlocks(msg: JsonNode, type: String, field: String): String =
        blocks(msg, type).joinToString("\n\n") { it.path(field).asText() }

    private fun systemBody(msg: JsonNode): String {
        val content = msg.path("content").takeIf { it.isTextual }?.asText().orEmpty()
        val sections = msg.path("sections")
        val sectionsText = if (sections.isObject) {
            sections.properties().joinToString("\n\n") { (k, v) ->
                "## $k\n\n" + (if (v.isTextual) v.asText() else v.toString())
            }
        } else {
            ""
        }
        return listOf(content, sectionsText).filter { it.isNotBlank() }.joinToString("\n\n")
    }

    private fun fileName(ts: String, seq: Long, sessionHash: String, role: String): String {
        val stamp = runCatching { stampFmt.format(Instant.parse(ts)) }
            .getOrElse { ts.filter { it.isDigit() }.take(14).padEnd(14, '0') }
        return "$stamp-${seq.toString().padStart(4, '0')}-$sessionHash-$role.md"
    }

    private fun normalizeTs(raw: String): String {
        if (raw.isBlank()) return Instant.now().truncatedTo(ChronoUnit.SECONDS).toString()
        return runCatching { Instant.parse(raw).truncatedTo(ChronoUnit.SECONDS).toString() }
            .getOrElse {
                val n = raw.toLongOrNull()
                if (n != null) {
                    val ms = if (n < 10_000_000_000L) n * 1000 else n
                    Instant.ofEpochMilli(ms).truncatedTo(ChronoUnit.SECONDS).toString()
                } else {
                    raw
                }
            }
    }

    private fun qaTs(run: String): String? {
        val m = Regex("^(\\d{4}-\\d{2}-\\d{2})T(\\d{2})-(\\d{2})-(\\d{2})$").matchEntire(run) ?: return null
        return "${m.groupValues[1]}T${m.groupValues[2]}:${m.groupValues[3]}:${m.groupValues[4]}Z"
    }

    private fun nowIso(): String = Instant.now().truncatedTo(ChronoUnit.SECONDS).toString()

    private fun projectKey(cwd: String?): String {
        val name = (cwd ?: "").replace('\\', '/').trimEnd('/').substringAfterLast('/')
        return name.lowercase().replace(Regex("[^a-z0-9._-]+"), "-").trim('-').ifEmpty { "unknown" }
    }

    private fun projectFromDir(dirName: String): String {
        val parts = dirName.split('-').filter { it.isNotBlank() }
        return projectKey(parts.lastOrNull() ?: dirName)
    }

    fun ticketOf(sessionId: String): String? =
        Regex("^(?:dev|mt)-(.+)$").matchEntire(sessionId)?.groupValues?.get(1)?.takeIf { it.isNotBlank() }

    private fun sha1Hex(s: String): String =
        MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun JsonNode.asLongOrNull(): Long? = if (isNumber) asLong() else asText().toLongOrNull()
    private fun JsonNode.doubleOrNull(): Double? = if (isNumber) asDouble() else asText().toDoubleOrNull()
}

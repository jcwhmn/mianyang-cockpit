package com.mianyang.cockpit.domain

import java.security.MessageDigest

/** 一条已解析的记录(字段口径 = recorder v0.3 frontmatter;设计文档 §1)。 */
data class ParsedRecord(
    val fileName: String,
    val sessionHash: String,
    val project: String,
    val cwd: String?,
    val ts: String,
    val seq: Long,
    val role: String,
    val tier: String,
    val parent: String?,
    val turn: String?,
    val source: String?,
    val provider: String?,
    val model: String?,
    val stopReason: String?,
    val tokensIn: Long?,
    val tokensOut: Long?,
    val tokensJson: String?,
    val cost: Double?,
    val thinkingLevel: String?,
    val toolName: String?,
    val toolCallId: String?,
    val isError: Boolean?,
    val images: Long?,
    val chars: Long?,
    val contentHash: String?,
    val extraJson: String?,
    val body: String,
)

sealed interface ParseResult {
    data class Ok(val record: ParsedRecord) : ParseResult

    data class Rejected(val fileName: String, val reason: String) : ParseResult
}

/**
 * md → ParsedRecord,纯函数(Adapter-005:domain 不依赖框架)。
 * 容错策略(架构文档 §3):未知 key 原样留 extraJson;缺关键字段/v1 遗留/shape 不符 → Rejected,绝不半条入库。
 */
object RecordParser {
    const val SCHEMA = "mianyang.record/v3"
    private val ROLES = setOf("in", "out", "tool", "sys", "wire")
    private val TIERS = setOf("overview", "detail")
    private val KNOWN = setOf(
        "schema", "session_id", "project", "cwd", "ts", "seq", "role", "tier", "parent", "turn",
        "source", "provider", "model", "stop_reason", "tokens", "cost", "thinking_level",
        "tool_name", "tool_call_id", "is_error", "images", "chars", "hash", "tools", "tool_calls", "truncated",
    )

    fun sha1Prefix(sessionId: String): String =
        MessageDigest.getInstance("SHA-1").digest(sessionId.toByteArray())
            .take(4).joinToString("") { "%02x".format(it) }

    fun parse(fileName: String, text: String): ParseResult {
        val normalized = text.replace("\r\n", "\n")
        val split = splitFrontmatter(normalized) ?: return ParseResult.Rejected(fileName, "no-frontmatter")
        val fields = split.first
        val body = split.second

        val schema = str(fields["schema"])
        if (schema == "mianyang.record/v1") return ParseResult.Rejected(fileName, "legacy-v1")
        if (schema != SCHEMA) return ParseResult.Rejected(fileName, "schema-mismatch")
        val sessionId = str(fields["session_id"]) ?: return ParseResult.Rejected(fileName, "missing-session_id")
        val seq = num(fields["seq"]) ?: return ParseResult.Rejected(fileName, "legacy-v1-or-missing-seq")
        val role = str(fields["role"]) ?: return ParseResult.Rejected(fileName, "missing-role")
        if (role !in ROLES) return ParseResult.Rejected(fileName, "bad-role:$role")
        val tier = str(fields["tier"]) ?: return ParseResult.Rejected(fileName, "missing-tier")
        if (tier !in TIERS) return ParseResult.Rejected(fileName, "bad-tier:$tier")
        val ts = str(fields["ts"]) ?: return ParseResult.Rejected(fileName, "missing-ts")
        val project = str(fields["project"]) ?: return ParseResult.Rejected(fileName, "missing-project")

        val sessionHash = sha1Prefix(sessionId)
        val nameParts = fileName.removeSuffix(".md").split("-")
        if (nameParts.size != 4) return ParseResult.Rejected(fileName, "bad-filename")
        if (nameParts[2] != sessionHash) return ParseResult.Rejected(fileName, "session-hash-mismatch")
        if (nameParts[3] != role) return ParseResult.Rejected(fileName, "filename-role-mismatch")

        val tokensJson = fields["tokens"]
        val tokens = tokensJson?.let { parseFlatJson(it) }
        val extra = fields.filterKeys { it !in KNOWN }
            .entries.joinToString(",", "{", "}") { (k, v) -> "\"$k\":${v}" }

        return ParseResult.Ok(
            ParsedRecord(
                fileName = fileName,
                sessionHash = sessionHash,
                project = project,
                cwd = str(fields["cwd"]),
                ts = ts,
                seq = seq,
                role = role,
                tier = tier,
                parent = str(fields["parent"]),
                turn = str(fields["turn"]),
                source = str(fields["source"]),
                provider = str(fields["provider"]),
                model = str(fields["model"]),
                stopReason = str(fields["stop_reason"]),
                tokensIn = tokens?.get("input")?.toLongOrNull(),
                tokensOut = tokens?.get("output")?.toLongOrNull(),
                tokensJson = tokensJson,
                cost = numDouble(fields["cost"]),
                thinkingLevel = str(fields["thinking_level"]),
                toolName = str(fields["tool_name"]),
                toolCallId = str(fields["tool_call_id"]),
                isError = bool(fields["is_error"]),
                images = num(fields["images"]),
                chars = num(fields["chars"]),
                contentHash = str(fields["hash"]),
                extraJson = extra.takeIf { it != "{}" },
                body = body,
            ),
        )
    }

    /** 首个 "---" 行到下一个裸 "---" 行 = frontmatter;其后空一行,再是正文。 */
    internal fun splitFrontmatter(text: String): Pair<Map<String, String>, String>? {
        val lines = text.split("\n")
        if (lines.firstOrNull()?.trim() != "---") return null
        val end = lines.drop(1).indexOfFirst { it.trim() == "---" }
        if (end < 0) return null
        val fields = LinkedHashMap<String, String>()
        val rawLines = lines.subList(1, end + 1)
        rawLines.forEach { line ->
            val idx = line.indexOf(": ")
            if (idx > 0) fields[line.take(idx).trim()] = line.substring(idx + 2).trim()
        }
        // 跳过结束 "---" 与其后约定的空行
        val after = lines.drop(end + 2).toMutableList()
        if (after.firstOrNull() == "") after.removeAt(0)
        return fields to after.joinToString("\n")
    }

    private fun str(raw: String?): String? {
        if (raw == null || raw == "null") return null
        val t = raw.trim()
        return when {
            t.length >= 2 && t.startsWith("\"") && t.endsWith("\"") -> t.substring(1, t.length - 1).unescape()
            t.startsWith("{") -> t
            else -> t.ifEmpty { null }
        }
    }

    private fun num(raw: String?): Long? = raw?.trim()?.toLongOrNull()

    private fun numDouble(raw: String?): Double? = raw?.trim()?.toDoubleOrNull()

    private fun bool(raw: String?): Boolean? = when (raw?.trim()) {
        "true" -> true
        "false" -> false
        else -> null
    }

    /** 扁平对象如 {"input":180,"output":61};够本项目用,不引 JSON 库。 */
    private fun parseFlatJson(raw: String): Map<String, String> =
        Regex("\"([^\"]+)\"\\s*:\\s*(\"([^\"]*)\"|[^,}]+)")
            .findAll(raw)
            .associate { it.groupValues[1] to (it.groupValues[3].ifEmpty { it.groupValues[2].trim().trim('"') }) }

    private fun String.unescape(): String =
        replace("\\\"", "\"").replace("\\\\", "\\").replace("\\n", "\n").replace("\\t", "\t")
}
package com.mianyang.cockpit.api

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.node.ObjectNode

/**
 * MIANYANG-29(设计文档 §3.1):auto-model 配置的读写 —— 真相源就是扩展用的那一个文件,不另存一份。
 * 校验口径与 `pi-extensions/auto-model` 的 `parseConfig` 对齐:非法整份拒绝,绝不写坏文件。
 */
@RestController
class SettingsController(
    @Value("\${mianyang.auto-model-config-file:\${user.home}/.pi/agent/auto-model-config.json}")
    private val configPath: String,
) {
    private val mapper = ObjectMapper()
    private val file: Path get() = Path.of(configPath)

    @GetMapping("/api/settings/auto-model")
    fun get(): Map<String, Any?> = read()

    @PutMapping("/api/settings/auto-model")
    fun put(@RequestBody body: JsonNode?): Map<String, Any?> {
        if (body == null || !body.isObject) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "body 必须是 JSON 对象")
        try {
            validate(body)
        } catch (e: BadConfig) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, e.detail)
        }
        Files.createDirectories(file.parent)
        // MIANYANG-29:写前备份(只留最近一份 .bak),误保存可一键回到上版
        if (Files.exists(file)) Files.copy(file, Path.of("$file.bak"), StandardCopyOption.REPLACE_EXISTING)
        val tmp = Files.createTempFile(file.parent, "auto-model-config", ".tmp")
        Files.writeString(tmp, mapper.writerWithDefaultPrettyPrinter().writeValueAsString(body) + "\n")
        Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING)
        return read()
    }

    @DeleteMapping("/api/settings/auto-model")
    fun delete(): Map<String, Any?> {
        Files.deleteIfExists(file)
        return read()
    }

    /** config = 生效值(缺失→内置默认;非法→默认 + error,与扩展行为一致);raw = 文件原文。 */
    internal fun read(): Map<String, Any?> {
        if (!Files.exists(file)) return mapOf("path" to configPath, "exists" to false, "config" to defaults())
        val raw = Files.readString(file)
        val error =
            try {
                validate(mapper.readTree(raw))
                null
            } catch (e: BadConfig) {
                e.detail
            } catch (e: Exception) {
                "not valid JSON: ${e.message}"
            }
        val config =
            if (error == null) effective(mapper.readTree(raw)) else defaults()
        return buildMap {
            put("path", configPath)
            put("exists", true)
            put("raw", raw)
            if (error != null) put("error", error)
            put("config", config)
        }
    }

    private fun validate(node: JsonNode) {
        if (!node.isObject) throw BadConfig("config 必须是 JSON 对象")
        node.get("chain")?.let { chainOf(it, "chain") }
        node.get("neverAutoSelect")?.let { chainOf(it, "neverAutoSelect") }
        node.get("timeWindows")?.let { windows ->
            if (!windows.isArray) throw BadConfig("timeWindows must be an array")
            for (w in windows) {
                if (!w.isObject) throw BadConfig("timeWindows item must be an object")
                val from = w.get("from")
                val to = w.get("to")
                if (from == null || !from.isIntegralNumber || from.asInt() !in 0..23) {
                    throw BadConfig("timeWindows.from must be an integer 0-23")
                }
                if (to == null || !to.isIntegralNumber || to.asInt() !in 1..24 || to.asInt() <= from.asInt()) {
                    throw BadConfig("timeWindows.to must be an integer 1-24 and > from")
                }
                w.get("chain")?.let { chainOf(it, "timeWindows.chain") }
            }
        }
        node.get("models")?.let { models ->
            if (!models.isObject) throw BadConfig("models must be an object")
            for ((_, v) in models.properties()) {
                if (!v.isString || v.asString().isEmpty()) {
                    throw BadConfig("models must map provider to a non-empty model id string")
                }
            }
        }
        for (key in listOf("cooldownMs", "cooldownEscalatedMs")) {
            node.get(key)?.let { v ->
                if (!v.isNumber || v.asDouble() <= 0.0) throw BadConfig("$key must be a positive number")
            }
        }
    }

    private fun chainOf(node: JsonNode, label: String) {
        if (!node.isArray || node.isEmpty || node.any { !it.isString || it.asString().isEmpty() }) {
            throw BadConfig("$label must be an array of non-empty strings")
        }
    }

    private fun defaults(): ObjectNode = mapper.readTree(DEFAULT_JSON) as ObjectNode

    /**
     * GET 的 config 必须是**生效值**:文件里省略的字段由扩展走默认,这里按同样口径补齐,
     * 否则前端表单拿到 undefined(models/cooldown 等)会崩,也与人看到的行为不一致。
     */
    private fun effective(parsed: JsonNode): ObjectNode {
        val out = defaults()
        for ((key, value) in parsed.properties()) {
            if (key == "models" && value.isObject) {
                val merged = out.get("models") as ObjectNode
                for ((provider, model) in value.properties()) merged.set(provider, model)
                out.set("models", merged)
            } else {
                out.set(key, value)
            }
        }
        return out
    }

    private class BadConfig(val detail: String) : RuntimeException(detail)

    private companion object {
        /** 与扩展 DEFAULT_CONFIG 逐字对齐(改一处必须改两处)。 */
        const val DEFAULT_JSON = """
{
  "chain": ["zai", "agent-plan", "qianfan"],
  "timeWindows": [{ "from": 0, "to": 8, "chain": ["qianfan", "zai", "agent-plan"] }],
  "models": {
    "zai": "glm-5.3-flash",
    "agent-plan": "deepseek-v4.1-flash-economy",
    "qianfan": "deepseek-v4.1-flash"
  },
  "cooldownMs": 18000000,
  "cooldownEscalatedMs": 86400000,
  "neverAutoSelect": ["deepseek"]
}
"""
    }
}

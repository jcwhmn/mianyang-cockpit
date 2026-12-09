package com.mianyang.cockpit.domain

import java.time.Instant
import java.time.ZoneId

/**
 * 第三列三种视图的文本投影(设计文档 §3):
 * request = 真正发出去的 payload;increment = 这次调用新加进对话的记录;tools = 该轮全部底层记录。
 * 纯函数,零依赖(ADR-005)。wire 体积大且可能被 recorder 按 512KB 截断,故不解析 JSON,只做原文/记录投影。
 */
object DetailView {
    const val INCREMENT = "increment"
    const val REQUEST = "request"
    const val TOOLS = "tools"

    private const val RAW_CAP = 4000
    private const val BODY_CAP = 2000
    private const val TOTAL_CAP = 24000

    /** 行对应的那次模型调用:in 行取该轮第一条 wire,其余取自己之前最后一条。 */
    fun callWire(turn: List<RecordRef>, row: ParsedRecord): RecordRef? = pickWire(ordered(turn), row)

    fun render(view: String, row: ParsedRecord, turn: List<RecordRef>): String {
        val records = ordered(turn)
        val wire = pickWire(records, row)
        val base = when (view) {
            REQUEST -> request(wire)
            TOOLS -> tools(records)
            else -> increment(records, wire)
        }
        // skill 等 harness 注入块:中列截走,这里补回(默认/工具链视图;请求视图里本来就含)
        val injected = injectedOf(row)
        return if (injected == null || view == REQUEST) base
        else "── 我 · harness 注入(${injected.length} 字)\n\n${cap(injected, BODY_CAP)}\n\n$base"
    }

    /** 用户消息里 <skill 起的注入块;没有则 null。 */
    private fun injectedOf(row: ParsedRecord): String? {
        if (row.role != "in" || row.tier != "overview") return null
        val i = row.body.indexOf("<skill")
        return if (i > 0) row.body.substring(i) else null
    }

    /** 轮内按 (ts, seq) 排;ts 是 ISO 串,可直接比较。 */
    private val order = compareBy<ParsedRecord>({ it.ts }, { it.seq })

    private fun ordered(turn: List<RecordRef>): List<RecordRef> =
        turn.sortedWith { a, b -> order.compare(a.record, b.record) }

    private fun pickWire(records: List<RecordRef>, row: ParsedRecord): RecordRef? {
        val wires = records.filter { it.record.role == "wire" }
        return if (row.role == "in") {
            wires.firstOrNull { order.compare(it.record, row) > 0 }
        } else {
            wires.lastOrNull { order.compare(it.record, row) < 0 }
        }
    }

    private fun request(wire: RecordRef?): String {
        if (wire == null) return "（这一轮没有 wire 记录 —— recorder 未开 WIRE,或 DETAIL=text）"
        val body = wire.record.body
        val note = if (body.length > RAW_CAP) "\n\n…… 共 ${body.length} 字,已显示前 $RAW_CAP" else ""
        return "wire #${wire.id} · ${wire.record.model ?: "?"} · ${body.length} 字\n\n${body.take(RAW_CAP)}$note"
    }

    /** 上一次 wire 之后、这一次 wire 之前新增的记录 = agent 这一轮真正追加进对话的东西。 */
    private fun increment(records: List<RecordRef>, wire: RecordRef?): String {
        if (wire == null) return "（这一轮没有 wire 记录 —— 切到「工具链」看原始记录）"
        val wi = records.indexOfFirst { it.id == wire.id }
        val pi = (wi - 1 downTo 0).firstOrNull { records[it].record.role == "wire" } ?: -1
        val slice = records.subList(pi + 1, wi).filter { it.record.tier == "detail" && it.record.role != "wire" }
        return if (slice.isEmpty()) "（没有新增对话:这次请求只带上 system 与之前的历史）" else join(slice)
    }

    private fun tools(records: List<RecordRef>): String {
        val slice = records.filter { it.record.tier == "detail" }
        return if (slice.isEmpty()) "（这一轮没有底层记录）" else join(slice)
    }

    /** 每条记录一段:标题行 + 正文(wire 只有标题,原文看「请求」视图)。整体超 TOTAL_CAP 就收口。 */
    private fun join(records: List<RecordRef>): String {
        val sb = StringBuilder()
        for (r in records) {
            sb.append("── ").append(r.record.role)
            if (r.record.toolName != null) sb.append(" · ").append(r.record.toolName)
            if (r.record.isError == true) sb.append(" · error")
            if (r.record.chars != null) sb.append(" · ").append(r.record.chars).append(" 字")
            sb.append(" · ").append(localHms(r.record.ts))
            if (r.record.role == "wire") {
                sb.append("\n（wire 原文见「请求」视图）")
            } else {
                sb.append("\n\n").append(cap(r.record.body, BODY_CAP))
            }
            sb.append("\n\n")
            if (sb.length > TOTAL_CAP) {
                sb.append("…… 已省略(共 ${records.size} 条记录)")
                break
            }
        }
        return sb.toString().trimEnd()
    }

    private fun cap(body: String, n: Int): String =
        if (body.length <= n) body else body.take(n) + "\n…… 本条 ${body.length} 字,已显示前 $n"

    /** ts(ISO UTC)→ 本机时区 HH:mm:ss(与 Timeline.localDate 同一转换口径)。 */
    private fun localHms(ts: String): String =
        runCatching { Instant.parse(ts).atZone(ZoneId.systemDefault()).toLocalTime().toString() }
            .getOrDefault(ts.take(19).takeLast(8))
}
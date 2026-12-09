package com.mianyang.cockpit.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DetailViewTest {
    private fun record(
        id: Long,
        seq: Long,
        role: String,
        tier: String,
        ts: String,
        toolName: String? = null,
        body: String = "body-$id",
    ) = ParsedRecord(
        fileName = "r$id.md", sessionHash = "a6a1a0c3", project = "demo", cwd = null, ts = ts, seq = seq,
        role = role, tier = tier, parent = null, turn = "in-1", source = null, provider = null, model = "m1",
        stopReason = null, tokensIn = null, tokensOut = null, tokensJson = null, cost = null,
        thinkingLevel = null, toolName = toolName, toolCallId = null, isError = null, images = null,
        chars = 1, contentHash = null, extraJson = null, body = body,
    )

    private val turn = listOf(
        RecordRef(1, record(1, 0, "in", "overview", "2026-12-08T04:30:00Z", body = "用户问题")),
        RecordRef(2, record(2, 1, "sys", "detail", "2026-12-08T04:30:00Z", body = "系统提示")),
        RecordRef(3, record(3, 2, "wire", "detail", "2026-12-08T04:30:01Z", body = "WIRE-ONE")),
        RecordRef(4, record(4, 3, "out", "detail", "2026-12-08T04:30:02Z", body = "调用 bash")),
        RecordRef(5, record(5, 4, "tool", "detail", "2026-12-08T04:30:03Z", toolName = "bash", body = "工具结果")),
        RecordRef(6, record(6, 5, "wire", "detail", "2026-12-08T04:30:04Z", body = "WIRE-TWO")),
        RecordRef(7, record(7, 6, "out", "overview", "2026-12-08T04:30:05Z", body = "最终回复")),
    )
    private val inRow = turn[0].record
    private val outRow = turn[6].record

    @Test
    fun `skill injection shows up in the third column increment view`() {
        val withSkill = record(9, 0, "in", "overview", "2026-12-08T04:30:00Z", body = "接续 handoff\n\n<skill name=\"handoff\">SKILLBODY</skill>")
        val text = DetailView.render(DetailView.INCREMENT, withSkill, turn)
        assertTrue("── 我 · harness 注入" in text)
        assertTrue("SKILLBODY" in text)
        // 请求视图不再重复头部(payload 里本来就有)
        val req = DetailView.render(DetailView.REQUEST, withSkill, turn)
        assertFalse("harness 注入" in req)
    }

    @Test
    fun `callWire pairs in-row with the first wire and out-row with the last one`() {
        assertEquals(3L, DetailView.callWire(turn, inRow)?.id)
        assertEquals(6L, DetailView.callWire(turn, outRow)?.id)
    }

    @Test
    fun `increment shows only what was added since the previous wire`() {
        val text = DetailView.render(DetailView.INCREMENT, outRow, turn)
        assertTrue("调用 bash" in text)
        assertTrue("工具结果" in text)
        assertFalse("WIRE" in text)
        assertFalse("最终回复" in text)
    }

    @Test
    fun `increment of a turn-start row shows the system prompt only`() {
        val text = DetailView.render(DetailView.INCREMENT, inRow, turn)
        assertTrue("系统提示" in text)
        assertFalse("WIRE" in text)
    }

    @Test
    fun `request shows the wire payload of that call`() {
        val text = DetailView.render(DetailView.REQUEST, outRow, turn)
        assertTrue("WIRE-TWO" in text)
        assertFalse("WIRE-ONE" in text)
        assertFalse("工具结果" in text)
    }

    @Test
    fun `tools lists every detail record with full bodies, wire included`() {
        val text = DetailView.render(DetailView.TOOLS, outRow, turn)
        listOf("sys", "out", "tool · bash", "wire").forEach { assertTrue(it in text, "missing $it") }
        assertTrue("工具结果" in text)
        assertTrue("系统提示" in text)
        assertTrue("WIRE-TWO" in text) // wire 原文原样,不再折叠成标题行
        assertFalse("最终回复" in text)
    }

    @Test
    fun `timestamps render in local time, not utc`() {
        // 04:30:03Z 在 UTC+8 是 12:30:03;不该再出现 UTC 的 04:30:03
        val text = DetailView.render(DetailView.TOOLS, outRow, turn)
        assertFalse("04:30:03" in text, "still showing UTC time")
        assertTrue("12:30:03" in text, "expected local 12:30:03")
    }

    @Test
    fun `tools renders every record in full, no truncation`() {
        val big = (1L..15L).map { q ->
            RecordRef(q + 10, record(q + 10, q, "tool", "detail", "2026-12-08T04:30:0${q % 10}Z", body = "x".repeat(20000)))
        }
        val text = DetailView.render(DetailView.TOOLS, outRow, big)
        assertFalse("已省略" in text)
        assertEquals(15 * 20000, text.count { it == 'x' })
    }
}
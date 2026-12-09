package com.mianyang.cockpit.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TimelineAssemblerTest {
    private fun record(
        id: Long,
        seq: Long,
        role: String,
        tier: String,
        ts: String,
        turn: String?,
        cost: Double? = null,
        model: String? = null,
        fileName: String = "$role-$id.md",
        body: String = "body-$id",
    ) = ParsedRecord(
        fileName = fileName, sessionHash = "a6a1a0c3", project = "demo", cwd = null, ts = ts, seq = seq,
        role = role, tier = tier, parent = null, turn = turn, source = null, provider = null, model = model,
        stopReason = null, tokensIn = null, tokensOut = null, tokensJson = null, cost = cost,
        thinkingLevel = null, toolName = null, toolCallId = null, isError = null, images = null,
        chars = 1, contentHash = null, extraJson = null, body = body,
    )

    private val turn1 = "in-1.md"
    private val turn2 = "in-5.md"

    private val twoTurns = listOf(
        RecordRef(1, record(1, 10, "in", "overview", "2026-12-08T04:30:00Z", turn1)),
        RecordRef(2, record(2, 11, "out", "overview", "2026-12-08T04:30:05Z", turn1, cost = 0.1, model = "m1")),
        RecordRef(3, record(3, 12, "tool", "detail", "2026-12-08T04:30:06Z", turn1)),
        RecordRef(4, record(4, 13, "tool", "detail", "2026-12-08T04:30:07Z", turn1)),
        RecordRef(5, record(5, 20, "in", "overview", "2026-12-08T04:31:00Z", turn2)),
        RecordRef(6, record(6, 21, "out", "overview", "2026-12-08T04:31:05Z", turn2, cost = 0.2, model = "m2")),
    )

    @Test
    fun `groups by turn, middle column only has in and out, counts detail`() {
        val tl = TimelineAssembler.assemble(twoTurns)

        assertEquals(2, tl.turns.size)
        val (t1, t2) = tl.turns
        assertEquals("in-1", t1.turnFile)
        // MIANYANG-9:tool/detail 不进中列,每轮最多 in+out 两行
        assertEquals(listOf("in", "out"), t1.messages.map { it.role })
        assertEquals(2, t1.summary.tools)
        assertEquals(0.1, t1.summary.cost)
        assertEquals(listOf("m1"), t1.summary.models)
        assertTrue(t1.messages.all { it.hasDetail })
        assertEquals("in-5", t2.turnFile)
        assertEquals(0, t2.summary.tools)
        assertTrue(t2.messages.none { it.hasDetail })
        assertEquals("2026-12-08T04:30:00Z", tl.startedAt)
        assertEquals("2026-12-08T04:31:05Z", tl.endedAt)
    }

    @Test
    fun `only overview in and out stay in the middle column`() {
        val refs = listOf(
            RecordRef(1, record(1, 1, "in", "overview", "t1", turn1)),
            RecordRef(2, record(2, 2, "sys", "detail", "t2", turn1)),
            RecordRef(3, record(3, 3, "wire", "detail", "t3", turn1)),
            RecordRef(4, record(4, 4, "tool", "detail", "t4", turn1, body = "x".repeat(5000))),
            RecordRef(5, record(5, 5, "out", "overview", "t5", turn1)),
            RecordRef(6, record(6, 6, "out", "detail", "t6", turn1)),
        )
        val msgs = TimelineAssembler.assemble(refs).turns.single().messages
        assertEquals(listOf("in", "out"), msgs.map { it.role })
    }

    @Test
    fun `harness skill injection is stripped out of the middle column`() {
        val refs = listOf(
            // 注入块在前,打字在后:中列只留打字 + 占位提示
            RecordRef(1, record(1, 1, "in", "overview", "t1", turn1, body = "<skill name=\"handoff\">注入内容</skill>\n接续 handoff 工作")),
            RecordRef(2, record(2, 2, "out", "overview", "t2", turn1)),
            // 纯注入(无打字):只留占位提示,不露原文
            RecordRef(3, record(3, 3, "in", "overview", "t3", turn2, body = "<skill name=\"pr\">整个 prompt 都是注入</skill>")),
            RecordRef(4, record(4, 4, "out", "overview", "t4", turn2)),
        )
        val msgs = TimelineAssembler.assemble(refs).turns.flatMap { it.messages }
        assertFalse("<skill" in msgs[0].body)
        assertEquals("接续 handoff 工作", msgs[0].body.substringBefore("\n\n……"))
        assertTrue("harness 注入" in msgs[0].body)
        assertEquals("…… harness 注入 39 字,见第三列", msgs[2].body)
        // agent 回复不受影响
        assertEquals("body-2", msgs[1].body)
    }

    @Test
    fun `in record whose turn points to an earlier in still opens its own turn`() {
        // 真实数据:seq 16 的 in 记录 turn 指向更早的 in(0010),不能因此丢消息
        val refs = listOf(
            RecordRef(1, record(1, 10, "in", "overview", "t0", "gone-in.md", fileName = "in-10.md")),
            RecordRef(2, record(2, 16, "in", "overview", "t1", "in-10.md", fileName = "in-16.md")),
            RecordRef(3, record(3, 18, "out", "overview", "t2", "in-16.md", model = "m1")),
        )

        val tl = TimelineAssembler.assemble(refs)

        assertEquals(listOf("in-10", "in-16"), tl.turns.map { it.turnFile })
        assertEquals(listOf("in", "out"), tl.turns[1].messages.map { it.role })
    }

    @Test
    fun `model switch inside one turn lists both in order`() {
        val refs = listOf(
            RecordRef(1, record(1, 1, "in", "overview", "t1", turn1)),
            RecordRef(2, record(2, 2, "out", "overview", "t2", turn1, model = "m1")),
            RecordRef(3, record(3, 3, "out", "overview", "t3", turn1, model = "m2")),
        )
        assertEquals(listOf("m1", "m2"), TimelineAssembler.assemble(refs).turns.single().summary.models)
    }

    @Test
    fun `empty input yields empty timeline`() {
        val tl = TimelineAssembler.assemble(emptyList())
        assertEquals(0, tl.turns.size)
        assertEquals("", tl.sessionHash)
    }
}
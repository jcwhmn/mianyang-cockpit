package com.mianyang.cockpit.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RecordParserTest {
    private fun fixture(name: String): String =
        javaClass.getResource("/fixtures/$name")!!.readText()

    private fun parseFixture(name: String): ParseResult = RecordParser.parse(name, fixture(name))

    @Test
    fun `parses overview in record from real fixture`() {
        val r = parseFixture("20261208043232-0016-a6a1a0c3-in.md") as ParseResult.Ok
        assertEquals("in", r.record.role)
        assertEquals("overview", r.record.tier)
        assertEquals(16, r.record.seq)
        assertEquals("a6a1a0c3", r.record.sessionHash)
        assertEquals("yangzhou", r.record.project)
        assertEquals("zed/tui", r.record.source)
        assertTrue(r.record.body.startsWith("oh，请转到正确的分支"))
        assertTrue(r.record.body.endsWith("\n") || r.record.body.isNotEmpty())
    }

    @Test
    fun `parses out record with tokens and cost`() {
        val r = parseFixture("20261208043232-0018-a6a1a0c3-out.md") as ParseResult.Ok
        assertEquals("out", r.record.role)
        assertEquals("glm-5.3-flash", r.record.model)
        assertEquals("zai", r.record.provider)
        assertEquals(180, r.record.tokensIn)
        assertEquals(61, r.record.tokensOut)
        assertEquals(0.00049718, r.record.cost)
        assertEquals("toolUse", r.record.stopReason)
        assertTrue(r.record.body.contains("tool calls"))
    }

    @Test
    fun `parses tool record`() {
        val r = parseFixture("20261208043236-0019-a6a1a0c3-tool.md") as ParseResult.Ok
        assertEquals("tool", r.record.role)
        assertEquals("bash", r.record.toolName)
        assertEquals(false, r.record.isError)
        assertTrue(r.record.toolCallId!!.startsWith("call_"))
    }

    @Test
    fun `parses sys and wire records with content hash`() {
        val sys = parseFixture("20261208042737-0001-a6a1a0c3-sys.md") as ParseResult.Ok
        assertEquals("sys", sys.record.role)
        assertEquals("7586d93cb9bb", sys.record.contentHash)

        val wire = parseFixture("20261208043236-0020-a6a1a0c3-wire.md") as ParseResult.Ok
        assertEquals("wire", wire.record.role)
        assertTrue(wire.record.body.isNotEmpty())
    }

    @Test
    fun `keeps unknown frontmatter keys in extraJson`() {
        val r = parseFixture("20261208050000-0007-a6a1a0c3-out.md") as ParseResult.Ok
        assertTrue(r.record.extraJson!!.contains("custom_future_field"))
        assertEquals(180, r.record.tokensIn)
        // 正文中的代码围栏不破坏解析
        assertTrue(r.record.body.contains("```kotlin"))
        assertTrue(r.record.body.contains("fun main()"))
    }

    @Test
    fun `rejects v1 legacy file`() {
        val r = parseFixture("20261207193909-d3ac-in.md") as ParseResult.Rejected
        assertEquals("legacy-v1", r.reason)
    }

    @Test
    fun `rejects missing frontmatter`() {
        val r = RecordParser.parse("x.md", "no frontmatter here") as ParseResult.Rejected
        assertEquals("no-frontmatter", r.reason)
    }

    @Test
    fun `rejects session hash mismatch`() {
        val text = fixture("20261208043232-0016-a6a1a0c3-in.md")
        val r = RecordParser.parse("20261208043232-0016-ffffffff-in.md", text) as ParseResult.Rejected
        assertEquals("session-hash-mismatch", r.reason)
    }

    @Test
    fun `rejects missing seq`() {
        val text = fixture("20261208050000-0007-a6a1a0c3-out.md").replace("\r\n", "\n").replace("seq: 17\n", "")
        val r = RecordParser.parse("20261208050000-0007-a6a1a0c3-out.md", text) as ParseResult.Rejected
        assertEquals("legacy-v1-or-missing-seq", r.reason)
    }

    @Test
    fun `rejects bad role`() {
        val text = fixture("20261208043232-0016-a6a1a0c3-in.md").replace("\r\n", "\n").replace("role: \"in\"", "role: \"bogus\"")
        val r = RecordParser.parse("20261208043232-0016-a6a1a0c3-in.md", text) as ParseResult.Rejected
        assertEquals("bad-role:bogus", r.reason)
    }

    @Test
    fun `sha1 prefix matches recorder key derivation`() {
        assertEquals("45ed92a7", RecordParser.sha1Prefix("01a253e7-d409-75c7-a48e-b5ffdb07034d"))
        assertEquals("bf07aacc", RecordParser.sha1Prefix("01a25203-df8e-701b-a146-06f48ca31e66"))
    }

    @Test
    fun `tolerates crlf line endings`() {
        val text = fixture("20261208043232-0016-a6a1a0c3-in.md").replace("\n", "\r\n")
        val r = RecordParser.parse("20261208043232-0016-a6a1a0c3-in.md", text) as ParseResult.Ok
        assertEquals(16, r.record.seq)
    }

    @Test
    fun `absent optional fields stay null`() {
        val r = parseFixture("20261208043232-0016-a6a1a0c3-in.md") as ParseResult.Ok
        assertNull(r.record.model)
        assertNull(r.record.cost)
        assertNull(r.record.toolName)
        assertNull(r.record.extraJson)
    }
}
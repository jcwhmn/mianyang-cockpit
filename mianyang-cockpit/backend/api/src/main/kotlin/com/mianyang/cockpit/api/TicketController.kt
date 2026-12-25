package com.mianyang.cockpit.api

import com.mianyang.cockpit.persistence.SessionRepository
import com.mianyang.cockpit.persistence.TicketSession
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RestController

/** 按票聚合(MIANYANG-20 / 设计 §20.3):session(ticket 前缀) + flow actions + qa index 三路合一。 */
@RestController
class TicketController(private val sessions: SessionRepository) {
    @GetMapping("/api/tickets/{ticket}")
    fun ticket(@PathVariable ticket: String): TicketResponse {
        val events = mutableListOf<TicketEvent>()
        sessions.ticketRecordRows(ticket).forEach { row ->
            val role = row["role"] as String?
            val toolName = row["tool_name"] as String?
            val model = row["model"] as String?
            val body = (row["body"] as String?).orEmpty()
            events += TicketEvent(
                ts = row["ts"] as String?,
                source = "session",
                kind = role,
                ticket = ticket,
                sessionHash = row["session_hash"] as String?,
                recordId = (row["id"] as Number).toLong(),
                role = role,
                toolName = toolName,
                model = model,
                title = listOfNotNull(role, model, toolName).joinToString(" · "),
                detail = body.take(2000),
                tokensIn = (row["tokens_in"] as Number?)?.toLong(),
                tokensOut = (row["tokens_out"] as Number?)?.toLong(),
                cost = (row["cost"] as Number?)?.toDouble(),
                blobId = (row["blob_id"] as Number?)?.toLong(),
            )
        }
        sessions.flowActionsByTicket(ticket).forEach { a ->
            events += TicketEvent(
                ts = a.at, source = "flow", kind = a.action, ticket = ticket,
                title = listOfNotNull(a.tier, a.action, a.result).joinToString(" · "),
                detail = listOfNotNull(a.key?.let { "key=$it" }, a.ms?.let { "${it}ms" }, a.revert?.let { "revert: $it" }).joinToString(" | "),
                tier = a.tier, result = a.result, revert = a.revert,
            )
        }
        sessions.qaRunsByTicket(ticket).forEach { q ->
            events += TicketEvent(
                ts = q.ts, source = "qa", kind = q.verdict, ticket = ticket,
                title = "QA ${q.run} · ${q.verdict ?: "?"}" + if (q.rework) " · rework" else "",
                detail = listOfNotNull(
                    q.headSha?.let { "head=$it" },
                    q.buildMs?.let { "build=${it}ms" },
                    q.e2eMs?.let { "e2e=${it}ms" },
                    q.failuresJson?.let { "failures=$it" },
                    if (q.env) "env-failure" else null,
                ).joinToString(" | "),
                verdict = q.verdict, headSha = q.headSha, buildMs = q.buildMs, e2eMs = q.e2eMs,
            )
        }
        events.sortWith(compareBy({ it.ts?.ifBlank { "9999" } ?: "9999" }, { it.source }, { it.recordId ?: 0L }))
        return TicketResponse(ticket, sessions.sessionsByTicket(ticket), events)
    }
}

data class TicketResponse(
    val ticket: String,
    val sessions: List<TicketSession>,
    val events: List<TicketEvent>,
)

data class TicketEvent(
    val ts: String?,
    val source: String,
    val kind: String?,
    val ticket: String,
    val sessionHash: String? = null,
    val recordId: Long? = null,
    val role: String? = null,
    val toolName: String? = null,
    val model: String? = null,
    val title: String? = null,
    val detail: String? = null,
    val tokensIn: Long? = null,
    val tokensOut: Long? = null,
    val cost: Double? = null,
    val blobId: Long? = null,
    val tier: String? = null,
    val result: String? = null,
    val revert: String? = null,
    val verdict: String? = null,
    val headSha: String? = null,
    val buildMs: Long? = null,
    val e2eMs: Long? = null,
)

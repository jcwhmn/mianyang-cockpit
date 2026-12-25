package com.mianyang.cockpit.api
import com.mianyang.cockpit.persistence.SessionRepository
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
data class EngineCycleView(
    val id: Long,
    val project: String?,
    val ts: String?,
    val ms: Long?,
    val tickets: Long?,
    val board: Long?,
    val backlog: Long?,
    val planned: Long?,
    val findings: Map<String, Any?>?,
    val executed: JsonNode?,
    val cards: JsonNode?,
    val receipts: JsonNode?,
    val signals: JsonNode?,
    val woken: JsonNode?,
    val warnings: JsonNode?,
    val rawJson: String?,
    val blobId: Long?,
)
/** MIANYANG-35:boss 周期日志只读查询(设计文档 §3「引擎周期日志」)。 */
@RestController
class EngineController(private val sessions: SessionRepository) {
    private val mapper = ObjectMapper()
    @GetMapping("/api/engine/cycles")
    fun cycles(
        @RequestParam(required = false) project: String?,
        @RequestParam(defaultValue = "20") limit: Int,
    ): List<EngineCycleView> {
        val cap = limit.coerceIn(1, 200)
        val proj = project?.trim()?.takeIf { it.isNotEmpty() }
        return sessions.engineCycles(proj, cap).map { r ->
            val substate = parse(r.findingsBySubstateJson)
            val findings = if (r.findingsTotal == null && substate == null) null
                else linkedMapOf<String, Any?>("total" to r.findingsTotal, "bySubstate" to substate)
            EngineCycleView(
                id = r.id, project = r.project, ts = r.ts, ms = r.ms, tickets = r.tickets,
                board = r.board, backlog = r.backlog, planned = r.planned, findings = findings,
                executed = parse(r.executedJson), cards = parse(r.cardsJson),
                receipts = parse(r.receiptsJson), signals = parse(r.signalsJson),
                woken = parse(r.wokenJson), warnings = parse(r.warningsJson),
                rawJson = r.rawJson, blobId = r.blobId,
            )
        }
    }
    private fun parse(s: String?): JsonNode? =
        if (s == null) null else runCatching { mapper.readTree(s) }.getOrNull()
}

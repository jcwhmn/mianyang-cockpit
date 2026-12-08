package com.mianyang.cockpit.api

import com.mianyang.cockpit.domain.DetailView
import com.mianyang.cockpit.domain.RecordRef
import com.mianyang.cockpit.domain.SessionTimeline
import com.mianyang.cockpit.domain.TimelineAssembler
import com.mianyang.cockpit.persistence.ProjectSummary
import com.mianyang.cockpit.persistence.RecordRepository
import com.mianyang.cockpit.persistence.SessionSummary
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException

/** W2:只读查询(设计文档 §3 响应形状)。 */
@RestController
class QueryController(private val repo: RecordRepository) {
    @GetMapping("/api/projects")
    fun projects(): List<ProjectSummary> = repo.projects()

    @GetMapping("/api/projects/{project}/sessions")
    fun sessions(@PathVariable project: String): List<SessionSummary> = repo.sessions(project)

    @GetMapping("/api/sessions/{sessionHash}/timeline")
    fun timeline(
        @PathVariable sessionHash: String,
        @RequestParam(required = false) since: String?,
        @RequestParam(defaultValue = "false") all: Boolean,
    ): SessionTimeline {
        val refs = repo.sessionRecords(sessionHash)
        if (refs.isEmpty()) throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such session")
        // 默认停在全为最近活动日;?all=true 看全量;?since=YYYY-MM-DD 指定起点
        val window = if (all) null else since ?: TimelineAssembler.lastActivityDate(refs)
        return TimelineAssembler.assemble(refs, window)
    }

    /** 单条详情,时间线默认不载,点开才取。view 选第三列视图:increment(默认)/request/tools。 */
    @GetMapping("/api/records/{id}/detail")
    fun detail(
        @PathVariable id: Long,
        @RequestParam(defaultValue = DetailView.INCREMENT) view: String,
    ): RecordDetail {
        val ref: RecordRef = repo.findById(id)
            ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such record")
        val r = ref.record
        val turn = repo.turnRecords(r.sessionHash, TimelineAssembler.turnKey(r))
        return RecordDetail(
            recordId = ref.id,
            fileName = r.fileName,
            sessionHash = r.sessionHash,
            ts = r.ts,
            seq = r.seq,
            role = r.role,
            tier = r.tier,
            model = r.model,
            provider = r.provider,
            toolName = r.toolName,
            error = r.isError,
            tokensIn = r.tokensIn,
            tokensOut = r.tokensOut,
            cost = r.cost,
            thinkingLevel = r.thinkingLevel,
            chars = r.chars,
            extraJson = r.extraJson,
            body = r.body,
            view = view,
            viewBody = DetailView.render(view, r, turn),
            wireRecordId = DetailView.callWire(turn, r)?.id,
            labels = ref.labels,
        )
    }

    /** 请求原文(text/plain;recorder 超过 512KB 会截断,截断处有标注)。 */
    @GetMapping("/api/records/{id}/raw", produces = [MediaType.TEXT_PLAIN_VALUE])
    fun raw(@PathVariable id: Long): String =
        repo.findById(id)?.record?.body
            ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such record")
}

data class RecordDetail(
    val recordId: Long,
    val fileName: String,
    val sessionHash: String,
    val ts: String,
    val seq: Long,
    val role: String,
    val tier: String,
    val model: String?,
    val provider: String?,
    val toolName: String?,
    val error: Boolean?, // JSON 里叫 error:Jackson 会把 isError 序列化成 error,直接按实际形状命名
    val tokensIn: Long?,
    val tokensOut: Long?,
    val cost: Double?,
    val thinkingLevel: String?,
    val chars: Long?,
    val extraJson: String?,
    val body: String,
    val view: String = DetailView.INCREMENT,
    val viewBody: String = "",
    val wireRecordId: Long? = null,
    val labels: List<String> = emptyList(),
)
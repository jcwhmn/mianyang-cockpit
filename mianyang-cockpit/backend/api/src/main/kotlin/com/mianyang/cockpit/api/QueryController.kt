package com.mianyang.cockpit.api

import com.mianyang.cockpit.domain.DetailView
import com.mianyang.cockpit.domain.RecordRef
import com.mianyang.cockpit.domain.SessionTimeline
import com.mianyang.cockpit.domain.TimelineAssembler
import com.mianyang.cockpit.persistence.ProjectSummary
import com.mianyang.cockpit.persistence.RecordRepository
import com.mianyang.cockpit.persistence.SessionRepository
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
class QueryController(private val repo: RecordRepository, private val sessions: SessionRepository) {
    @GetMapping("/api/projects")
    fun projects(): List<ProjectSummary> = repo.projects()

    @GetMapping("/api/projects/{project}/sessions")
    fun sessions(@PathVariable project: String): List<SessionSummary> = repo.sessions(project)

    /** 项目级跨会话时间线(首页选项目直达的那张表):按轮分页,每页 limit 轮;turn/session 参数直达定位。 */
    @GetMapping("/api/projects/{project}/timeline")
    fun projectTimeline(
        @PathVariable project: String,
        @RequestParam(defaultValue = "0") offset: Int,
        @RequestParam(defaultValue = "3") limit: Int,
        @RequestParam(required = false) turn: String?,
        @RequestParam(required = false) session: String?,
    ): SessionTimeline {
        val index = repo.projectTurnIndex(project)
        if (index.isEmpty()) throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such project")
        val cap = limit.coerceIn(1, 50)
        // 直达定位:指定轮 → 该轮当窗口最旧;指定 session → 该会话最早一轮当窗口最旧
        val resolved = when {
            turn != null -> index.indexOfFirst { it.key == turn }.takeIf { it >= 0 }
            session != null -> index.indexOfLast { it.sessionHash == session }.takeIf { it >= 0 }
            else -> null
        } ?: offset.coerceIn(0, index.size - 1)
        val keys = index.subList(resolved, minOf(resolved + cap, index.size)).map { it.key }
        val tl = TimelineAssembler.assemble(repo.recordsByTurnKeys(project, keys))
        return tl.copy(
            project = project,
            offset = resolved,
            totalTurns = index.size,
            hasOlder = resolved + cap < index.size,
            hasNewer = resolved > 0,
        )
    }

    /** 单会话时间线(保留:搜索结果按会话跳转用)。 */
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

    /** 单条详情,时间线默认不载,点开才取。view 选第三列视图:increment(默认)/request。 */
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

    /** 请求正文原文(text/plain);大块工具输出在 large_blobs 时返回完整原文。 */
    @GetMapping("/api/records/{id}/raw", produces = [MediaType.TEXT_PLAIN_VALUE])
    fun raw(@PathVariable id: Long): String =
        repo.rawTextOf(id) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such record")

    /** 大块分表按需取(MIANYANG-20):tool 输出/图片在 large_blobs,不进 records.body 大字段。 */
    @GetMapping("/api/blobs/{id}", produces = [MediaType.TEXT_PLAIN_VALUE])
    fun blob(@PathVariable id: Long): String =
        sessions.blobBody(id) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such blob")

    /**
     * 第三列「工具链」分页(MIANYANG-12):一轮 detail 记录按 (ts, seq) 每页 limit 条。
     * 只发头部 + 非 wire 正文;wire 单条可达 512KB,点开才走 /raw。
     */
    @GetMapping("/api/records/{id}/details")
    fun details(
        @PathVariable id: Long,
        @RequestParam(defaultValue = "0") offset: Int,
        @RequestParam(defaultValue = "10") limit: Int,
        @RequestParam(defaultValue = "false") includeSys: Boolean,
    ): TurnDetails {
        val ref: RecordRef = repo.findById(id)
            ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such record")
        val r = ref.record
        val turnKey = TimelineAssembler.turnKey(r)
        val off = offset.coerceAtLeast(0)
        val (page, total) = repo.turnDetailPage(r.sessionHash, turnKey, off, limit.coerceIn(1, 50), includeSys)
        return TurnDetails(
            recordId = id,
            turnFile = turnKey,
            injected = DetailView.injectedOf(r),
            records = page.map { ref ->
                val rec = ref.record
                DetailRow(
                    recordId = ref.id,
                    role = rec.role,
                    toolName = rec.toolName,
                    ts = rec.ts,
                    chars = rec.chars,
                    error = rec.isError,
                    body = rec.body.takeUnless { rec.role == "wire" || it.isEmpty() },
                )
            },
            offset = off,
            total = total,
            hasMore = off + page.size < total,
        )
    }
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
/** 第三列「工具链」一页(MIANYANG-12):records 里 wire 的 body 为 null,点开走 /raw。 */
data class TurnDetails(
    val recordId: Long,
    val turnFile: String,
    val injected: String?,
    val records: List<DetailRow>,
    val offset: Int,
    val total: Int,
    val hasMore: Boolean,
)

data class DetailRow(
    val recordId: Long,
    val role: String,
    val toolName: String?,
    val ts: String,
    val chars: Long?,
    val error: Boolean?,
    val body: String?,
)

package com.mianyang.cockpit.domain

import java.time.Instant
import java.time.ZoneId

/** 带库内 id 的记录(时间线/详情都要 id 供前端回取);labels 是 record 级用户标注。 */
data class RecordRef(val id: Long, val record: ParsedRecord, val labels: List<String> = emptyList())

data class TimelineMessage(
    val recordId: Long,
    val ts: String,
    val role: String,
    val tier: String,
    val body: String,
    val chars: Long?,
    val model: String?,
    val modelChanged: Boolean,
    val hasDetail: Boolean,
    val toolName: String? = null,
    val labels: List<String> = emptyList(),
)

data class TurnSummary(val tools: Int, val cost: Double, val models: List<String>)

data class TimelineTurn(
    val turnFile: String,
    val sessionHash: String,
    val startedAt: String,
    val summary: TurnSummary,
    val messages: List<TimelineMessage>,
)

data class SessionTimeline(
    val sessionHash: String,
    val project: String,
    val startedAt: String,
    val endedAt: String,
    val turns: List<TimelineTurn>,
    /** 当前窗口起点(本地日期 YYYY-MM-DD);null = 显示全部。 */
    val since: String? = null,
    /** 窗口之前的轮数(前端「向上翻」用)。 */
    val earlierTurns: Int = 0,
    /** 项目级按轮分页(首页的表):本窗口在全部轮中的起点(0 = 最新)。 */
    val offset: Int = 0,
    val totalTurns: Int = turns.size,
    val hasOlder: Boolean = false,
    val hasNewer: Boolean = false,
)

/**
 * 记录行 → 时间线(设计文档 §3):中列不等于只等整轮——
 * 轮内除 wire/sys 外全部成行(in、out 含 detail 的工具调用、tool 结果),有多少显示多少;
 * detail 行正文截断展示,完整内容仍走第三列「展开细节」。wire 是请求 payload(单条可达数百KB)且每步一份,只留作细节;sys 每轮一份大提示,同样不进中列。turn 是分组单位。
 * 纯函数,零依赖(ADR-005)。since = 只显示该本地日期起的轮,之前的只给计数。
 */
object TimelineAssembler {
    fun assemble(refs: List<RecordRef>, since: String? = null): SessionTimeline {
        val ordered = refs.sortedWith(compareBy({ it.record.ts }, { it.record.seq }))
        val detailTurns = ordered.filter { it.record.tier == "detail" || it.record.role in DETAIL_ROLES }
            .map { keyOf(it.record) }.toSet()

        // 会话内 model 切换点:按 seq 顺序,变化的那条标记(用户要「从哪条信息开始变 model」)
        var lastModel: String? = null
        val modelChanged = HashMap<Long, Boolean>()
        ordered.filter { it.record.tier == "overview" }.forEach { ref ->
            if (ref.record.role == "out" && ref.record.model != null) {
                modelChanged[ref.id] = lastModel != null && ref.record.model != lastModel
                lastModel = ref.record.model
            }
        }

        val turns = ordered
            .filter { it.record.tier == "overview" && it.record.role in setOf("in", "out") }
            .groupBy { keyOf(it.record) }
            .entries
            // 跨会话:seq 只在会话内有序,轮序必须按时间(结合 ts/seq 会话内并列时兜底)
            .sortedBy { (_, msgs) -> msgs.first().record.ts }
            .map { (turnFile, msgs) ->
                val inTurn = ordered.filter { keyOf(it.record) == turnFile }
                TimelineTurn(
                    turnFile = turnFile,
                    sessionHash = msgs.first().record.sessionHash,
                    startedAt = msgs.first().record.ts,
                    summary = TurnSummary(
                        tools = inTurn.count { it.record.role == "tool" },
                        cost = inTurn.sumOf { it.record.cost ?: 0.0 },
                        models = inTurn.filter { it.record.role == "out" }.mapNotNull { it.record.model }.distinct(),
                    ),
                    messages = inTurn
                        .filter { it.record.role != "wire" && it.record.role != "sys" }
                        .map { m ->
                            TimelineMessage(
                                recordId = m.id,
                                ts = m.record.ts,
                                role = m.record.role,
                                tier = m.record.tier,
                                body = if (m.record.tier == "detail") capBody(m.record.body) else userText(m.record),
                                chars = m.record.chars,
                                model = m.record.model,
                                modelChanged = modelChanged[m.id] == true,
                                hasDetail = turnFile in detailTurns,
                                toolName = m.record.toolName,
                                labels = m.labels,
                            )
                        },
                )
            }

        val (earlierTurns, shownTurns) =
            if (since == null) emptyList<TimelineTurn>() to turns
            else turns.partition { localDate(it.startedAt) < since }

        return SessionTimeline(
            sessionHash = ordered.firstOrNull()?.record?.sessionHash ?: "",
            project = ordered.firstOrNull()?.record?.project ?: "",
            startedAt = ordered.firstOrNull()?.record?.ts ?: "",
            endedAt = ordered.lastOrNull()?.record?.ts ?: "",
            turns = shownTurns,
            since = since,
            earlierTurns = earlierTurns.size,
        )
    }

    /** 会话最近活动日(本地日期);时间线默认停在这里,不空页。 */
    fun lastActivityDate(refs: List<RecordRef>): String? =
        refs.maxByOrNull { it.record.ts }?.let { localDate(it.record.ts) }

    /** ts(ISO UTC)→ 本机时区的 YYYY-MM-DD;解析失败退回字面前 10 位。 */
    private fun localDate(ts: String): String =
        runCatching { Instant.parse(ts).atZone(ZoneId.systemDefault()).toLocalDate().toString() }
            .getOrElse { ts.take(10) }

    private val DETAIL_ROLES = setOf("tool", "sys", "wire")

    /** detail 行中列截断(完整内容走第三列);overview 行(用户/最终回复)不截。 */
    private const val DETAIL_BODY_CAP = 2000

    private fun capBody(body: String): String =
        if (body.length <= DETAIL_BODY_CAP) body
        else body.take(DETAIL_BODY_CAP) + "\n…… 本条 ${body.length} 字,完整内容点「展开细节」"

    /**
     * 用户消息中列只显示真正打字的文字:skill 等 harness 注入块(<skill …)不是对话,
     * 截到第三列(DetailView 增量视图展示)。agent 回复不截。
     */
    private fun userText(r: ParsedRecord): String {
        if (r.role != "in") return r.body
        val i = r.body.indexOf("<skill")
        if (i <= 0) return r.body
        return r.body.take(i).trimEnd() + "\n\n…… harness 注入 ${r.body.length - i} 字,见第三列"
    }

    /**
     * 分组键(去 .md 后缀,与 frontmatter 的 turn 口径一致)。
     * in = 自身(每条用户消息开新一轮;真实数据里 in 的 turn 可能指向更早的 in),其余 = turn 字段。
     */
    fun turnKey(r: ParsedRecord): String = turnKey(r.role, r.turn, r.fileName)

    /** 同上,但只给三个字段(搜索聚合用,不必构造整条记录)。 */
    fun turnKey(role: String, turn: String?, fileName: String): String =
        (if (role == "in") fileName else turn ?: fileName).removeSuffix(".md")

    private fun keyOf(r: ParsedRecord): String = turnKey(r)
}
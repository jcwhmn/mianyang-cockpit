# mianyang handoff · 2026-12-09(时间线表格化定稿)

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。第 1 步 **recorder**(pi extension,v0.4,可用);第 2 步 **mianyang-cockpit**(web 驾驶舱)——**W0–W6 + 第三列三视图全部合入 main**,时间线/搜索/label/统计可用;时间线布局按用户多轮反馈定稿为「三列表格 + 第三列视图开关」。

## 权威文档(先读,不要靠本 handoff 转述)

- `D:/obsidian/projects/mianyang/` —— PRD、`cockpit-需求文档.md`、`cockpit-架构文档.md`、`cockpit-ADR.md`、`cockpit-开发流程.md`、`cockpit-设计文档.md`(§3 API 形状、§5 组件树、§7 切片表;时间线布局/搜索/label/stats 已按实测同步)。
- `D:/code/mianyang/recorder/README.md`、`D:/code/mianyang/mianyang-cockpit/README.md`(运行/测试矩阵/API 清单,**别在这里重抄**)。
- 仓:https://github.com/jcwhmn/mianyang-cockpit(公开);PR #1–#15 已 squash 合入 main。

## 账本现状

- MIANYANG-1…10 全 **Done**。10(PR #19)= 无限滚动:滚动/「← 更早」「更新 →」增量插入不清屏(客户端 TimelineBoard 持累积 turns,wheel+scroll 双监听,向上插入校正 scrollTop);「⇱ 最新」/session/对话下拉三个直达仍清屏重置 3/5/10 条窗口。后端零改动。
- 待建票:第三列视图(增量/请求/工具链 + `?view=` 开关)**已完成并合入(PR #12 / `b8cd142`)**;yangzhou 里没建这条票(建票归人)—拍板是否补建与补挂迭代。
- Release「原型 v0.1」**仍 open**(用户 2026-12-09 明确:先不要结束 release)。
- **Sprint 1 仍是 planned(未激活)**——这是他看到"看板空了"的直接原因;激活与否属排期决定,未动。
- 待拍板:是否立「搜索/统计完全体」里程碑 / 激活 Sprint 1 / 关闭 Release。

## 当前时间线布局(定稿口径,改前先问)

三列表格,列宽固定 `120px | 1fr | 2fr`(第二列:第三列 = 1:2),展开**不重排**:

| 列 | 内容 |
|---|---|
| 1 | 时:分 + `展开细节 ↓/收起细节 ↑` + label 芯片 + `＋ label` |
| 2 | 主题:我/agent + model + 正文(不混任何控件) |
| 3 | 细节:chips(`role/tier`、tokens、cost、字数)+ 原文;顶部与主题平齐 |

- **首页选项目 → 直接进跨会话时间线表**(PR #14;会话列表页已废,`/p/{p}/s/{hash}` 只重定向)。按轮分页,每页 3 轮(数据大,不一次全渲染):
  - 工具栏:`← 更早` / `更新 →`(到最新页点它 = 重查库拉新轮,不用 SSE)+ 刷新 + 第三列三视图 + session/对话下拉直达(`?session=` / `?turn=`,目标轮当窗口最旧)
  - 页头 `第 X–Y 轮 / 共 Z 轮`;重启线画在表内 session 变化处
  - 轮序必须按 ts 排(seq 只在会话内有序,跨会话按 seq 会交错——踩过);会话页仍占满整页(maxWidth=false)
- **skill 等 harness 注入块不进中列**(PR #18,废 PR #15 的 i=0 不截特例):中列「我」行用正则剔除全部 `<skill>…</skill>` 块,注入后的打字保留;纯注入只留「…… harness 注入 N 字,见第三列」。注入块在第三列增量视图头部(`── 我 · harness 注入`)。展示层截分,recorder 不动。
- 第二/三列之间是**列边界分割线**(第三列 `borderLeft` + `alignSelf: stretch`,收起时也是同宽空列,位置恒定)。
- 顶部控件(左→右):起始时间(今天/昨天/日期/定位/全部)· **刷新**(整页 `location.reload()`,展开会收起、滚动位置由浏览器恢复;不能用普通 `<a>`,同页不同查询参数会被客户端路由接管成软导航)· 第三列视图开关(增量/请求/工具链,`?view=`,缺省增量)。
- 第三列高度随行拉伸:`display:flex` 列、内部 `height:100%`、`pre` `flex: 1 1 auto; minHeight: 96`,**无 maxHeight/竖向滚动条**。
- **中列 = 主对话,只认 in/out**(MIANYANG-9 定稿):轮 = 1 in + 1/0 out(overview),detail/tool/wire/sys 一律不进中列,展开细节走第三列;中列每行最多 in+out 两行。时间线窗口一次 1~10 轮(下拉可选)。
- 本地时间口径(PR #13):前端展示与「今天/昨天」全按本机时区(`todayYmd` 修了 `toISOString` 的 0–8 点错位);第三列视图时间戳后端转本机时区;**库内继续存 UTC,不迁移**。
- **每轮一行**(MIANYANG-9 定稿):中列一个 turn 一行(第一列 时间/轮级标签/＋label,第二列 in→out 消息块,第三列顶部「展开细节」);TurnSummary 是行下摘要;`out detail`/`tool` 只在第三列。
- 第三列:默认视图 = **工具链**(整轮全部底层记录原文,含 wire payload);三视图均无截断/无折叠(wire 正文也原样输出)。超大正文 >20 万字用只读 textarea + 70vh 内部滚动渲染(内容不变,避免页面被撑到百万 px 高)。实测一轮可达 11.7MB / 124 段,展开渲染 ~9s(纯文本排版成本)。
- **进行中的轮之前“看不到新信息”不是故障**:recorder 只在模型说完整段话时写 out overview;现在工具循环也成行,但每行的「展开细节」仍只对该轮内记录有效。
- 代码在 `mianyang-cockpit/frontend/components/timeline/TimelineRow.tsx`(`GRID` 常量 + `TimelineRow`/`TurnSummary`/`RestartDivider`)。
- **第三列视图开关**(2026-12-09 新增,页面级、`?view=` 记住、缺省 `increment`):

| view | 内容 |
|---|---|
| `increment`(默认) | 这一行那次模型调用**新增**进对话的记录(上一次 assistant 输出 + 工具结果),每条正文 ≤2000 字、整块 ≤24000 字 |
| `request` | 发给模型的 payload 原文,前 4000 字 + 「打开原文 ↗」→ `GET /api/records/{id}/raw`(text/plain) |
| `tools` | 该轮全部底层记录(sys/out-detail/每个 tool)按 (ts,seq) 排;wire 只留标题行 |

- 行↔调用配对(`DetailView.pickWire`):in 行取该轮第一条 wire,其余取自己之前最后一条(`ts,seq` 序)。
- 投影是纯函数 `domain/.../DetailView.kt`,API 在 `QueryController.detail?view=`(响应多 `view`/`viewBody`/`wireRecordId`)+ `/raw`。

## 口径/坑(会再踩的)

- **JSON 错误标志叫 `error`**:Jackson 把 Kotlin `isError` 序列化成 `error`;DTO 已按实际形状命名(查询参数仍叫 `isError`)。
- **wire = 发出去的请求 payload,不含模型回复**(回复是 `out` 记录);`messages` 是累积历史,单条最大 524KB(原始 2.5MB,recorder `MAX_WIRE=512KB` 截断,尾部是 `[truncated N chars]`,**JSON 不完整**)。所以视图层不解析 wire JSON,只做原文/记录投影。
- **搜索**:FTS5 trigram(≥3 字符),两字词退化 LIKE 且片段按关键词裁 ≤240 字;wire 不入索引(V2 触发器维护)。详见 ADR-004 与 README。
- **label 改名走 `PUT /api/labels/{id}`**(不用 PATCH:默认 RestTemplate 的 JDK 客户端不支持 PATCH);改名按 id 自动级联。`标整轮` 会覆盖该轮 wire/tool/sys 记录。
- **时间线窗口**:`/api/sessions/{hash}/timeline?since=YYYY-MM-DD&all=true`,默认 `since` = 会话最近活动日(本机时区);响应带 `since`/`earlierTurns`,前端首尾「↑ 再往前看」。
- **RestTemplate 会把已 %-编码的中文再编一次** → 测试里直接传中文。
- **重启前端后必须确认真的起来了**,后端同理:`.next` 是 `output: standalone`,旧进程占 3100 时新进程只会在 `/tmp/next.log` 里报 `EADDRINUSE`,页面仍是旧构建(本轮踩过);**8090 后端也会踩**(MIANYANG-9 合入后页面仍旧乱,就是 8090 上残留旧 bootRun 进程,新起的静默失败)。检查两个端口 `Get-NetTCPConnection -State Listen` 的 PID 是否是新起的,或看 `/tmp/next.log`、`/tmp/backend.log`。
- 测试纪律:Kotlin 必须 2.4.21;`GRADLE_USER_HOME=F:\repo\gradle`;任何 `@SpringBootTest` 必须把 `mianyang.record-dir` 指到临时目录(曾把生产记录搬空)。
- **github 网络抖动频繁**:`git push/fetch` 报 `Connection was reset`,重试 2–5 次即成功;`gh pr merge` 失败也可能**实际已合并**,重试前先看 PR 状态(`gh pr view`),别重复建 PR。

## 数据现状

- `D:/data/mianyang/mianyang.db`:**4000+ 条**(recorder 持续记录当前会话,数字在涨),2 个项目;生产库已应用 V2(FTS)。
- `D:/data/mianyang/.processed/` 30 天缓冲;`~/.pi` jsonl 是不动的兜底。
- 真实数据全部落在 2026-12-08 一个本地日,所以"跨天翻页"只能用 `?since=<未来日期>` 人为触发(空窗口 + 更早计数)来验证。

## 下一步

1. 待拍板:Release 关闭 / 新里程碑 / Sprint 1 激活。
2. backlog:搜索分页(现 limit 200 无 offset)、SSE 自动刷新(现靠「更新 →」重查)、e2e 覆盖搜索/统计页、code-review 整体过一遍。

## 工作约定(全局 AGENTS.md 之外)

- 用户用中文;可逆实现决策自主做,**布局/契约变更先讲理解再动手**(本轮用户明确要求先讲)。
- PR 流程:代码切片 `feat/MIANYANG-N-slug`(或 `fix/`) + PR + squash;W4/W5 曾合并成一个 PR(#4),已记录偏离;布局返工走独立 `fix/` PR。
- 实测优先:每切片用 `D:/data/mianyang` 真实数据跑一遍,并用浏览器截图/`eval` 量布局(别只看源码)。
- ponytail full:最小改动,不做没要的功能。
- 会话收口更新本文件。

## suggested skills

- `handoff` —— 收口更新本文件。
- `brainstorming` —— 用户改布局/交互时先讲清理解再写代码(本轮就是这么定稿的)。
- `code-review` —— 收口前对 cockpit 做一次 review(旧待办)。
- `tdd` —— 再动后端 SQL/时间线窗口逻辑时先写测试。
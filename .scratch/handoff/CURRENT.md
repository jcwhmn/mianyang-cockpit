# mianyang handoff · 2026-12-10(时间线交互定稿 + 第三列全文)

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。第 1 步 **recorder**(pi extension,v0.4,可用);第 2 步 **mianyang-cockpit**(web 驾驶舱)——W0–W6 + 后续交互返工全部合入 main;时间线 = 三列表格、每轮一行、无限滚动、第三列全文原样。

## 权威文档(先读,别靠本 handoff 转述)

- `D:/obsidian/projects/mianyang/` —— PRD、`cockpit-需求文档.md`、`cockpit-架构文档.md`、`cockpit-ADR.md`、`cockpit-开发流程.md`、`cockpit-设计文档.md`(§3 API 形状、§5 组件树、§7 切片表)。
- `D:/code/mianyang/recorder/README.md`、`D:/code/mianyang/mianyang-cockpit/README.md`(运行/测试矩阵/API 清单)。
- 仓:https://github.com/jcwhmn/mianyang-cockpit(公开)。

## 账本现状(yangzhou 项目 MIANYANG)

- MIANYANG-1…10 全 **Done**;MIANYANG-11 **To Do**(第三列 wire JSON 美化,见票)。
- 关键 PR:#16(中列只 in/out)、#17(工具栏吸顶)、#18(skill 注入剔净)、#19(无限滚动)、#20(轮序修)、#21(第三列全文 + 默认工具链 + 超大文本 textarea)。
- **偏离记录**:`0d237bd`(去三处截断)与 `75747cc`(handoff)是直接提交 main,没走 PR。
- Release「原型 v0.1」仍 open;Sprint 1 仍 planned(未激活)——都归人拍板。

## 时间线布局(定稿口径,改前先问)

三列表格,列宽固定 `120px | 1fr | 2fr`,展开**不重排**。**一个 turn = 一行**:

| 列 | 内容 |
|---|---|
| 1 | 时:分 + 轮级 label 芯片(点击摘除) + `＋ label`(标整轮) |
| 2 | 主对话:**只有 in/out 两段**(「我」打字 → 「agent」回复)+ model 徽章 |
| 3 | 顶部 `展开细节 ↓`(每轮只有一个);展开 = 该轮全部底层记录原文 |

- **中列只认 overview 的 in/out**:`out detail`(工具调用)、`tool`、`wire`、`sys` 一律不进中列(`TimelineAssembler.messages` 过滤 `tier=overview && role in (in,out)`);turn summary(工具数/成本/模型)仍在行下。
- **skill 等 harness 注入不进中列**:正则剔除全部 `<skill>…</skill>` 块;纯注入只留「…… harness 注入 N 字,见第三列」;注入块在第三列头部补回(`DetailView.injectedOf`)。
- **轮序 = 新在上、旧在下**(PR #20):API 窗口内返回旧→新升序,前端 `TimelineBoard` 统一 reverse。
- **无限滚动**(PR #19):滚动/`← 更早` 追加更早轮到下方、`更新 →`/上滚 插入更新轮到上方,**不清屏**;向上插入后按 scrollHeight 差校正 scrollTop。**清屏直达**只有三个:「⇱ 最新」、session 下拉、对话下拉(+ 视图/每页轮数开关,靠父组件 `key` 重置)。
- 工具栏(更新/更早/每页 3,5,10/视图开关/下拉) **sticky 吸顶**(PR #17)。
- **第三列全文原样**(PR #21):三条视图均无截断、无折叠——wire 正文也原样输出(以前是「wire 原文见请求视图」一行)。**默认视图 = 工具链**(`?view=` 缺省)。
- 超大正文(>20 万字)用只读 `textarea` + `70vh` 内部滚动渲染(内容不变;避免 12MB 文本把页面撑到百万 px 高)。实测一轮工具链视图可达 **11.7MB / 124 段 / 含 36 份 wire**,展开渲染 ~9s(用户已知并接受)。
- 本地时间口径:本机时区展示,库内存 UTC 不迁移。

## 口径/坑(会再踩的)

- **搜索结果 ≠ 详情内容**:第三列内容取决于 URL 里的 `?view=`。`increment` 只显示「上次调用之后新增的记录」(看上去像被折叠),`tools` 才是整轮全文。排查「内容太少」先看 URL。
- **JSON 错误标志叫 `error`**(Jackson 把 `isError` 序列化成 `error`)。
- **wire = 发出去的请求 payload,不含模型回复**;recorder `MAX_WIRE=512KB` 截断,尾部 `[truncated N chars]` → **JSON 不完整**,任何解析都要能回退。
- **重启前端/后端后必须确认真的起来了**:旧进程占 3100 或 8090 时,新进程静默 `EADDRINUSE` 失败,页面/接口仍是旧代码(本轮踩了两次)。检查 `Get-NetTCPConnection -LocalPort 3100,8090 -State Listen` 的 PID 是否是新进程,或看 `/tmp/next.log`、`/tmp/backend.log`。
- 当前常驻进程(2026-12-10):后端 8090 PID 58448、前端 3100 PID 49412(dev 模式)。
- **测试纪律**:Kotlin 2.4.21;`GRADLE_USER_HOME=F:\repo\gradle`;`@SpringBootTest` 必须把 `mianyang.record-dir` 指向临时目录(曾把生产记录搬空)。
- **domain 模块零依赖**(ADR-005):别往里加 Jackson 等库。
- github 网络抖动频繁:`git push/fetch` 报 `Connection was reset` 重试 2–5 次;`gh pr merge` 失败也可能已合并,先 `gh pr view` 看状态。
- 项目级时间线会**跨会话混排**(同一项目可能有多个并行 pi 会话),重启线画在 session 变化处——这是设计行为,不是 bug。

## 数据现状

- `D:/data/mianyang/mianyang.db`:业务表 4 张(`records` / `labels` / `record_labels` / `flyway_schema_history`),`records` 7400+ 条且持续增长;FTS 表 `records_fts*` 由触发器维护,别手改。
- 本机没装 sqlite3 CLI,用 `python -c "import sqlite3; ..."` 或 DBeaver(SQLite 驱动)。
- `D:/data/mianyang/.processed/` 30 天缓冲;`~/.pi` jsonl 兜底不动。

## 下一步

1. **MIANYANG-11(进行中,已开工未写代码)**:第三列 wire 正文 JSON 美化——2 空格缩进、一行一字段;**内容一字不删不截断**;非 wire 记录与中列零改动;截断的 wire 必须回退原文不报错。`domain` 零依赖,别拉 Jackson(建议手写扫描器:尊重字符串/转义,只重排空白)。
   - 已 `assign me`、`move In Progress`、挂入 Sprint 1(planned)、建分支 `feat/MIANYANG-11-json-pretty`(未提交任何代码)。
2. 待拍板(未回答):**视图开关(增量/请求/工具链)删不删**。用户已确认「全量 + 慢」可以接受,倾向删掉开关固定为全文;删属已发布语义变更,须用户点头。
3. backlog:搜索分页(现 limit 200 无 offset)、SSE 自动刷新、e2e 覆盖搜索/统计页、code-review 整体过一遍。

## 工作约定(全局 AGENTS.md 之外)

- 用户用中文;可逆实现决策自主做,**布局/契约变更先讲理解再动手**。
- PR 流程:`feat|fix/MIANYANG-N-slug` + PR + squash。**别再直接提交 main**(已发生两次)。
- 实测优先:用 `D:/data/mianyang` 真实数据 + 浏览器 `eval` 量内容/布局,别只看源码;结论要带数字(字数、段数、PID)。
- ponytail full:最小改动,不做没要的功能。
- 会话收口更新本文件。

## suggested skills

- `handoff` —— 收口更新本文件。
- `brainstorming` —— 用户改布局/交互时先讲清理解再写代码。
- `code-review` —— 收口前对 cockpit 做一次 review(旧待办)。
- `yangzhou` —— 建票/推状态/挂 sprint。
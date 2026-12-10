# mianyang handoff · 2026-12-10(第三列分页 + 工作顺序惯例)

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。第 1 步 **recorder**(pi extension,v0.4,可用);第 2 步 **mianyang-cockpit**(web 驾驶舱)——W0–W6 + 后续交互返工全部合入 main;时间线 = 三列表格、每轮一行、无限滚动;第三列 = **分页记录列表**(每页 10 条,wire 点开才取)。

## 权威文档(先读,别靠本 handoff 转述)

- `D:/code/mianyang/AGENTS.md` —— **工作顺序:立票 → 文档 → 工作**(2026-12-10 定,项目级加严)
- `D:/obsidian/projects/mianyang/` —— PRD、`cockpit-需求文档.md`、`cockpit-架构文档.md`、`cockpit-ADR.md`、`cockpit-开发流程.md`、`cockpit-设计文档.md`(§3 API 形状、§5 组件树、§7 切片表)
- `D:/code/mianyang/recorder/README.md`、`D:/code/mianyang/mianyang-cockpit/README.md`(运行/测试矩阵/API 清单)
- 仓:https://github.com/jcwhmn/mianyang-cockpit(公开)

## 账本现状(yangzhou 项目 MIANYANG)

- MIANYANG-1…**13** 全 **Done**;backlog:搜索分页、SSE、e2e 覆盖、out/detail 的 tool-call 参数 JSON 美化(MIANYANG-13 讨论过未立项)。
- 关键 PR:#16(中列只 in/out)、#17(工具栏吸顶)、#18(skill 注入剔净)、#19(无限滚动)、#20(轮序修)、#21(第三列全文)、#22(第三列分页,87MB→16KB)、**#24(角色着色 + sys 开关)**。
- **MIANYANG-11 关票但没写代码**:票称 wire 未美化,实测不成立(recorder 写盘即 `JSON.stringify(payload,null,2)`,3527/3527 条已缩进);理由已追加进票描述。
- **偏离记录**:`0d237bd`(去三处截断)与 `75747cc`(handoff)直接提交 main,没走 PR。
- Release「原型 v0.1」仍 open;Sprint 1 仍 planned(未激活)——归人拍板。

## 时间线布局(定稿口径,改前先问)

三列表格,列宽固定 `120px | 1fr | 2fr`,展开**不重排**。**一个 turn = 一行**:

| 列 | 内容 |
|---|---|
| 1 | 时:分 + 轮级 label 芯片(点击摘除) + `＋ label`(标整轮) |
| 2 | 主对话:**只有 in/out 两段**(「我」打字 → 「agent」回复)+ model 徽章 |
| 3 | 顶部 `展开细节 ↓`(每轮只有一个);展开 = **分页**该轮底层记录(10 条/页,`更多 ↓` 追加;wire 只给标题行,点开才取正文)。角色色:in 蓝/out 绿/tool 橙/wire 紫/sys 灰;工具栏「sys」开关控制 sys 行(URL `?sys=1`,关后已渲染的 sys 行保留) |

- **中列只认 overview 的 in/out**:`out detail`(工具调用)、`tool`、`wire`、`sys` 一律不进中列(`TimelineAssembler.messages` 过滤 `tier=overview && role in (in,out)`);turn summary(工具数/成本/模型)仍在行下。
- **skill 等 harness 注入不进中列**:正则剔除全部 `<skill>…</skill>` 块;纯注入只留「…… harness 注入 N 字,见第三列」;注入块在第三列头部补回(`DetailView.injectedOf`)。
- **轮序 = 新在上、旧在下**(PR #20):API 窗口内返回旧→新升序,前端 `TimelineBoard` 统一 reverse。
- **无限滚动**(PR #19):滚动/`← 更早` 追加更早轮到下方、`更新 →`/上滚 插入更新轮到上方,**不清屏**;向上插入后按 scrollHeight 差校正 scrollTop。**清屏直达**只有三个:「⇱ 最新」、session 下拉、对话下拉(+ 视图/每页轮数开关,靠父组件 `key` 重置)。
- 工具栏(更新/更早/每页 3,5,10/视图开关/下拉) **sticky 吸顶**(PR #17)。
- **第三列 = 分页记录列表**(MIANYANG-12,PR #22):`GET /api/records/{id}/details?offset&limit`(缺省 10、上限 50)按 (ts,seq) 返回头部 + 非 wire 正文;wire 的 `body=null`,点开走 `/raw` 纯文本。内容一字不删不截断,只是按 10 条一页到。**默认视图 = 工具链**(`?view=` 缺省)。
- **为什么分页**(实测,别再改回去):wire 是整段对话的**累计快照**,最大一轮 161 条 wire = 72.6MB,旧接口一次发 87MB JSON / 1858ms,浏览器排版 8MB 文本 4.1s;分页后首屏 **16.5KB / 49ms**、UI 185ms。逐条内容与 DB 原文 484/484 一致。
- 超大正文(>20 万字)仍用只读 `textarea` + `70vh` 内滚;现在单条 wire 最大 524KB,不会再触发。
- 本地时间口径:本机时区展示,库内存 UTC 不迁移。

## 口径/坑(会再踩的)

- **搜索结果 ≠ 详情内容**:第三列内容取决于 URL 里的 `?view=`。`increment` 只显示「上次调用之后新增的记录」(看上去像被折叠),`tools` 才是整轮全量(分页)。排查「内容太少」先看 URL。
- **`?view=tools` 不再返回一整坨 `viewBody`**:整轮文本已删除(MIANYANG-12),前端走 `/details` 分页;传 `view=tools` 到 `/detail` 会静默退回 increment 文本。
- **JSON 错误标志叫 `error`**(Jackson 把 `isError` 序列化成 `error`)。
- **wire = 发出去的请求 payload,不含模型回复**;recorder `MAX_WIRE=512KB` 截断,尾部 `[truncated N chars]` → **JSON 不完整**,任何解析都要能回退。
- **重启前端/后端后必须确认真的起来了**:旧进程占 3100 或 8090 时,新进程静默 `EADDRINUSE` 失败,页面/接口仍是旧代码(本轮踩了两次)。检查 `Get-NetTCPConnection -LocalPort 3100,8090 -State Listen` 的 PID 是否是新进程,或看 `/tmp/next.log`、`/tmp/backend.log`。
- 当前常驻进程(2026-12-10 18:3x):后端 8090 PID 54908、前端 3100 PID 49412(dev 模式)。
- **库是 rollback-journal 不是 WAL**:ingest 每 5s 写库时,外部只读连接实测会被锁 >3s(`database is locked`);后端自己的读也可能被阻。开 WAL 是 1 行配置(`?journal_mode=WAL`),但改库文件状态→**先问人**(尚未开)。
- **测试纪律**:Kotlin 2.4.21;`GRADLE_USER_HOME=F:\repo\gradle`;`@SpringBootTest` 必须把 `mianyang.record-dir` 指向临时目录(曾把生产记录搬空)。
- **domain 模块零依赖**(ADR-005):别往里加 Jackson 等库。
- github 网络抖动频繁:`git push/fetch` 报 `Connection was reset` 重试 2–5 次;`gh pr merge` 失败也可能已合并,先 `gh pr view` 看状态。
- 项目级时间线会**跨会话混排**(同一项目可能有多个并行 pi 会话),重启线画在 session 变化处——这是设计行为,不是 bug。

## 数据现状

- `D:/data/mianyang/mianyang.db`:业务表 4 张(`records` / `labels` / `record_labels` / `flyway_schema_history`),`records` 7400+ 条且持续增长;FTS 表 `records_fts*` 由触发器维护,别手改。
- 本机没装 sqlite3 CLI,用 `python -c "import sqlite3; ..."` 或 DBeaver(SQLite 驱动)。
- `D:/data/mianyang/.processed/` 30 天缓冲;`~/.pi` jsonl 兜底不动。

## 下一步

1. **待拍板:开 WAL**(上一条)。不开则 ingest 写入时读会卡,「展开慢」会间歇性重现。
2. **待拍板:视图开关(增量/请求/工具链)删不删**。分页后用户已没再提「慢」,删除属已发布语义变更,须用户点头。
3. **待拍板:out/detail 的 tool-call 参数美化**(write/bash 的 minified 参数 JSON,\n 转义挤成一行)。方案 B(参数 JSON 2 空格 + 字符串值里 \n 还原成真换行)已演示给用户,等点头后立 MIANYANG-14。注意有 22/300 条参数 JSON 解析失败 → 必须回退原文。
4. backlog:搜索分页(现 limit 200 无 offset)、SSE 自动刷新、e2e 覆盖搜索/统计页/第三列分页、第三列滞滚自动加载(现为「更多 ↓」按钮)、`?turn=` 直达对「轮首 in 文件名作 key」的轮无效(index 键不一致,预存在,未修)、code-review 整体过一遍。

## 工作约定(全局 AGENTS.md 之外)

- 用户用中文;可逆实现决策自主做,**布局/契约变更先讲理解再动手**。
- **工作顺序 = 立票 → 文档 → 工作**(仓级 `AGENTS.md` 已落地):先建 MIANYANG 票(描述分段 + `- [ ]` 验收 + 预估 + 挂 sprint),再把契约写进 `D:/obsidian/projects/mianyang/` 权威文档,最后才写代码。
- PR 流程:`feat|fix/MIANYANG-N-slug` + PR + squash。**别再直接提交 main**(已发生两次)。
- 实测优先:用 `D:/data/mianyang` 真实数据 + 浏览器 `eval` 量内容/布局,别只看源码;结论要带数字(字数、段数、PID)。
- ponytail full:最小改动,不做没要的功能。
- 会话收口更新本文件。

## suggested skills

- `handoff` —— 收口更新本文件。
- `brainstorming` —— 用户改布局/交互时先讲清理解再写代码。
- `code-review` —— 收口前对 cockpit 做一次 review(旧待办)。
- `yangzhou` —— 建票/推状态/挂 sprint。
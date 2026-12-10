# mianyang handoff · 2026-12-10(第三列分页 + 角色着色/sys 开关)

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。第 1 步 **recorder**(pi extension,v0.4,可用);第 2 步 **mianyang-cockpit**(web 驾驶舱)——时间线三列表格、每轮一行、无限滚动;第三列 = **分页记录列表**(每页 10 条,`更多 ↓` 追加,wire 点开才取正文),带角色着色与 sys 开关。

## 权威文档(先读,别靠本 handoff 转述)

- `D:/code/mianyang/AGENTS.md` —— **工作顺序:立票 → 文档 → 工作**(2026-12-10 用户拍板,项目级加严;agent 自动读)
- `D:/obsidian/projects/mianyang/` —— PRD、需求/架构/ADR/开发流程/设计文档(**§3 = API 契约,契约变更先改它**)
- `D:/code/mianyang/recorder/README.md`、`D:/code/mianyang/mianyang-cockpit/README.md`(运行/API 清单)
- 仓:https://github.com/jcwhmn/mianyang-cockpit(公开)

## 账本现状(yangzhou 项目 MIANYANG)

- MIANYANG-1…**13** 全 **Done**。关键 PR:#21(第三列全文)、#22(第三列分页,87MB→16KB)、#23/#25(handoff)、**#24(角色着色 + sys 开关)**。
- **MIANYANG-11 关票没写代码**:票称 wire 未美化,实测不成立(recorder 写盘即 `JSON.stringify(payload,null,2)`,3527/3527 条已缩进);理由已写进票描述。

## 时间线布局(定稿口径,改前先问)

三列表格,列宽固定 `120px | 1fr | 2fr`,展开**不重排**,一个 turn = 一行:

| 列 | 内容 |
|---|---|
| 1 | 时:分 + 轮级 label 芯片 + `＋ label` |
| 2 | 主对话:只认 overview 的 in/out(+ model 徽章,agent=绿色芯片);行下轮摘要 |
| 3 | `展开细节 ↓` → **分页**(10 条/页):非 wire 记录头部+正文内联;wire 只给标题行,点开才 `GET /raw`。角色色:in 蓝/out 绿/tool 橙/wire 紫/sys 灰 |

- 第三列视图开关(增量/请求/工具链)仍在工具栏,缺省工具链(`?view=`);**「sys」开关**(MIANYANG-13):开 = `/details?includeSys=true`,关 = 后续分页不含 sys 但**已渲染的 sys 行保留**;URL `?sys=1` 用 replaceState 记忆,不导航不清屏。
- **分页依据**(实测,别改回去):wire = 整段对话的累计快照,最大一轮 161 条 wire = 72.6MB,旧整坨接口 87MB/1.9s、浏览器排版 8MB 文本 4.1s;分页后首屏 16.5KB/49ms、UI 185ms。逐条内容与 DB 原文 484/484 一致。
- 轮序 = 新在上(PR #20);无限滚动不清屏(PR #19);工具栏吸顶(#17);中列剔除 skill 注入、第三列补回(#18);超大正文(>20 万字)textarea + 70vh 内滚。
- 本地时间口径:本机时区展示,库存 UTC 不迁移。

## 口径/坑(会再踩的)

- **`?view=tools` 不再有整坨 `viewBody`**:`/detail?view=tools` 静默退回 increment 文本;前端走 `/details` 分页。排查「内容太少」先看 URL 的 `?view=`。
- **wire 可能被 recorder 按 512KB 截断**(尾部 `[truncated N chars]`)→ JSON 不完整,解析必须能回退原文。
- **库是 rollback-journal 不是 WAL**:ingest 每 5s 写库时外部读实测被锁 >3s。开 WAL = url 加 `?journal_mode=WAL`,但改库文件状态 → **先问人**(待拍板)。
- **`?turn=` 直达对部分旧轮无效**(预存在:projectTurnIndex 的 key 混用 turn 值与 file_name.md,轮首 in 记录分组不一致;未修,别当成新 bug)。
- **重启前后端后必须确认真的起来了**:旧进程占 3100/8090 时新进程静默失败;查 `Get-NetTCPConnection -LocalPort 3100,8090 -State Listen` 的 PID。
- 当前常驻进程(2026-12-10 18:3x):后端 8090 PID **54908**、前端 3100 PID **49412**(dev)。
- 测试纪律:Kotlin 2.4.21;`GRADLE_USER_HOME=F:\repo\gradle`;`@SpringBootTest` 的 `mianyang.record-dir` 必须指向临时目录。
- **domain 模块零依赖**(ADR-005);JSON 错误标志叫 `error`(Jackson 把 isError 序列化成 error)。
- github 抖动:push/merge 失败重试 2–5 次;`gh pr merge` 失败可能已合并,先 `gh pr view`。
- yangzhou API 坑:建票返回 `{itemId,number}`(别把整个 dict 当 id 用);assign 必须先于 move;`yz items move` 用 PowerShell 单引号传状态。

## 数据现状

- `D:/data/mianyang/mianyang.db`(1.47GB,rollback-journal):records 7400+ 且持续增长;FTS 表由触发器维护别手改。本机无 sqlite3 CLI,用 python(只读走 `file:...?mode=ro`,遇 `database is locked` 重试)。
- `D:/data/mianyang/.processed/` 30 天缓冲;`~/.pi` jsonl 兜底不动。

## 下一步

1. **待拍板:开 WAL**(一行配置,消读写互锁;改库文件状态须人点头)。
2. **待拍板:视图开关(增量/请求/工具链)删不删**(已发布语义变更,须点头)。
3. **待拍板:tool-call 参数美化**(用户贴过 `write {"content":"...\n..."}` 的例子):方案 B = 参数 JSON 2 空格 + 字符串值里 `\n` 还原真换行(已演示,效果用户认可过方向);点头后立 MIANYANG-14。实测 300 条 out/detail 中 278 条参数可 JSON 解析、22 条失败 → **必须回退原文**;只动 role=out && tier=detail,块外文字原样,围栏长度不定要按实际匹配。
4. backlog:搜索分页(limit 200 无 offset)、SSE 自动刷新、e2e 覆盖搜索/统计/第三列分页、第三列滚轮自动加载(现为按钮)、code-review 整体过一遍。

## 工作约定(全局 AGENTS.md 之外)

- 用户中文;**立票 → 文档 → 工作**(`D:/code/mianyang/AGENTS.md`);可逆决策自主做,布局/契约先讲理解再动手。
- PR:`feat|fix/MIANYANG-N-slug` + PR + squash,**别直接提交 main**。
- 实测优先:真实数据 + 浏览器 eval,结论带数字(MB/ms/条数/PID)。ponytail full:最小改动。
- 会话收口更新本文件。

## suggested skills

- `handoff` —— 收口更新本文件。
- `yangzhou` —— 建票/推状态/挂 sprint(API 直调模板在其 SKILL.md)。
- `brainstorming` —— 用户改布局/交互时先讲清理解再写代码。
- `code-review` —— 对 cockpit 整体过一遍(旧待办)。

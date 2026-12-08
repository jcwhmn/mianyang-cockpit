# mianyang handoff · 2026-12-09

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。第 1 步 **recorder**(pi extension,v0.4,已完成可用);第 2 步 **mianyang-cockpit**(web 驾驶舱)——W0–W3 已合入 main,时间线已可浏览,剩 W4 搜索 / W5 label+统计。

## 权威文档(先读,不要靠本 handoff 转述)

- `D:/obsidian/projects/mianyang/` —— 文档全在这:PRD(记录器契约)+ `cockpit-需求文档.md`(v1.0 已定稿)、`cockpit-架构文档.md`、`cockpit-ADR.md`(6 条,含 pg 可迁移约束)、`cockpit-开发流程.md`、`cockpit-设计文档.md`(§7 = W0–W5 切片表)。**改契约前先读并同步。**
- `D:/code/mianyang/recorder/README.md` —— 记录器装卸/配置/产物/局限。
- 仓:https://github.com/jcwhmn/mianyang-cockpit(公开);PR #1/#2/#3 已合 squash。
- 项目跟踪:yangzhou 独立项目 `MIANYANG`(与 YPJ 平级)。

## yangzhou 账本现状(2026-12-09)

- 里程碑「准备工作完成」= **completed**(五份文档定稿)
- 里程碑「原型可用(时间线可看)」= **completed**(gate W0–W3,4/4)
- MIANYANG-1…5 全 Done;MIANYANG-6 = W4 搜索、MIANYANG-7 = W5 label+统计,均 To Do,已挂 Release「原型 v0.1」与 Sprint 1(sprint 尚未激活:需要时用 `groups/{gid}/actions/start`)。

## 代码现状

- 后端 `mianyang-cockpit/backend`:gradle 三模块 `domain`(纯 Kotlin)/`persistence`(data-jdbc+Flyway)/`api`(Boot 4.2)。
  - `domain/RecordParser`(md 解析,Rejected 策略)、`domain/Timeline`(RecordRef/TimelineMessage/TimelineAssembler)
  - `persistence/RecordRepository`(全 ANSI SQL)
  - `api/IngestService` + `IngestScheduler`、`QueryController`(4 端点)、`HealthController`、`WebConfig`(CORS 3100)、`PersistenceConfig`(sqlite 方言借用 pg)
- 前端 `mianyang-cockpit/frontend`:Next 16 App Router + MUI 9;`app/page.tsx`(项目)、`app/p/[project]/page.tsx`(会话+重启线)、`app/p/[project]/s/[hash]/page.tsx`(三列时间线)、`components/timeline/TimelineRow.tsx`、`lib/api.ts`、`lib/time.ts`。
- 测试:`domain` 18 + `api` 10(Kotest 风格 kotlin.test + Spring Boot Test)、前端 vitest 7 + Playwright 1。全绿。
- 运行说明与测试矩阵见 `mianyang-cockpit/README.md`(含 e2e 前置条件)。

## 环境/踩坑(会再踩的)

- **Kotlin 必须 2.4.21**:2.5.0 在本机触发 `KotlinToolchainsImpl could not be instantiated`(Gradle 9.9.3 也无效)。Gradle 用项目 wrapper 9.9.3;`GRADLE_USER_HOME=F:\repo\gradle`,依赖缓存跨版本共享,升级不会全量重下。
- **测试绝不能碰生产记录**:任何 `@SpringBootTest` 都要把 `mianyang.record-dir` 指到临时目录。已有守卫:`IngestScheduler` 由 `mianyang.ingest.scheduled` 控制,`api/src/test/resources/application.yml` 关闭它(注意该 yml **整体遮蔽** main 的,datasource 也要给兜底)。曾因漏这一条,测试把 2598 个生产 md 搬进临时库(已恢复,别再来一次)。
- **Next 16 + MUI**:不能把 `Link` 当函数传给 client 组件(`CardActionArea component={Link}` → 500),用 `<Link>` 包 `CardContent`;`tsconfig` 已移除 `baseUrl`,只用 `paths`;MUI 组件不接受 `alignItems`/`flexWrap`/`display` 直接 prop,写进 `sx`。
- **数据语义**:真实数据里 in 记录的 `turn` 可能指向更早的 in,且 turn 字段不带 `.md` → 分组键 = 「in 用自身 / 其余用 turn」,统一 `removeSuffix(".md")`。`tier=detail` 的 out 记录(纯工具调用轮)不进中列,是 recorder 分层语义,不是 bug。
- `sqlite-jdbc` 的 `SUM(bool)` 是方言;统计 SQL 用 `CASE WHEN`。

## 数据现状

- `D:/data/mianyang/{yangzhou,mianyang}/` 只余最新几个 md;`D:/data/mianyang/.processed/` 有 3135 个(真实摄取后的 30 天缓冲,ADR-003)。
- 生产 DB `D:/data/mianyang/mianyang.db`:3135 条记录,2 个项目,6 个会话。**md 是传输格式,DB 才是长期存储**(忘掉这点会误判"数据丢了")。
- `~/.pi` 的 session jsonl 是不动的兜底。
- v1 遗留 2 个文件已被解析器拒收(留原地):`20261207193909-d3ac-in.md`、`20261207194317-9272-out.md`。

## 下一步

1. **W4 = MIANYANG-6**:FTS5(trigram)中文全文搜索 + 过滤(项目/时间/role/label/isError)+ `/search` 页。注意 ADR-004:搜索索引藏在 domain `SearchIndex` 接口后(pg 迁移点);wire 不入 FTS;`V2__fts.sql` 迁移 + 同事务维护。
2. **W5 = MIANYANG-7**:label CRUD(record 级多对多,改名级联,"标整轮"一键展开)+ 统计页(日×项目 × cost/token/轮数/工具调用/失败率)。
3. 两者完成后 Release「原型 v0.1」完整 → 可能立新里程碑(搜索/统计完全体)。

## 工作约定(全局 AGENTS.md 之外)

- 用户用中文;可逆实现决策自主做,契约/格式变更先问。
- **PR 流程**:代码切片走 `feat/MIANYANG-N-slug` 分支 + PR + squash 合入(PR 合入才算 item 完成);只有骨架/文档类小提交直推 main。
- 实测优先:每切片必须用 `D:/data/mianyang` 真实数据跑一遍,不只靠测试。
- ponytail full:最小改动,不做没要的功能。
- 会话收口更新本文件。

## suggested skills

- `handoff` —— 收尾时更新本文件。
- `tdd` —— W4 搜索解析/FTS 维护逻辑、W5 label 级联,先写测试。
- `diagnosing-bugs` —— 若 FTS 中文分词或 trigram 行为异常(未验证项)。
- `code-review` —— W5 收口前对整个 cockpit 做一次 review。
- `brainstorming` —— 用户若对搜索交互/统计指标提新想法,先探意图再动手。
- `ponytail` —— 已活跃,无需重调。
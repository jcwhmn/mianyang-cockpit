# mianyang handoff · 2026-12-08

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。当前在做第 1 步:**pi extension 记录器**(已 v0.4,可用);第 2 步是前后端完全体的 web app(未开工)。

## 权威文档(先读,不要靠本 handoff 的转述)

- `D:/obsidian/projects/mianyang/` —— **文档全在这**:PRD(记录器契约)+ `cockpit-需求文档.md` v1.0、`cockpit-架构文档.md`、`cockpit-ADR.md`、`cockpit-开发流程.md`、`cockpit-设计文档.md`(W0–W5 切片表在 §7)。改任何格式前先读并同步。
- `D:/obsidian/projects/mianyang/愿景.md` / `需求梳理.md` —— 需求源头。
- `D:/code/mianyang/recorder/README.md` —— 记录器的装卸、配置、产物、已知局限。

## 当前状态

- **recorder v0.4 已实现、已装、已实测**。代码在 `D:/code/mianyang/recorder/`(子项目,不在 ~/.pi 开发;`pi install ./recorder` 安装,改源码后重开会话或 `/reload` 生效)。
- 产物:`D:/data/mianyang/<project>/` 下平铺的 md,文件名 `<UTCts>-<seq4>-<sess8>-<in|out|tool|sys|wire>.md`。
- 两层:`tier: overview`(用户 prompt + agent 纯文本回复)/ `tier: detail`(thinking、工具调用参数、工具结果);旁挂 `sys`(system prompt,sha1 变更才写)与 `wire`(provider 原始 payload,sha1 去重,≤512KB)。
- 关联字段:`parent`(链式上一条)、`turn`(本轮的 in)、`ts`/`seq`。frontmatter 全机器事实,值一律 `JSON.stringify`;frontmatter 后**空一行**再写正文。
- 开关:`MIANYANG_RECORD_DIR`(默认 `D:/data/mianyang`)、`MIANYANG_RECORD_DETAIL=full|text`、`MIANYANG_RECORD_WIRE=1|0`。
- 已知坑(都踩过,别再踩):session uuid 前 8 位是时间戳会撞 → 目录/key 用 `sha1(sessionId)8`;agent 正文里的 ``` 会打坏结构 → 围栏长度随内容变长;`before_agent_start` 的 `event.prompt` 才是已展开 skill/template 的最终输入;`message_end` 比 `agent_end` 好(分段、打断前输出也在)。
- 已知局限(wire 不一定全量:续传型 provider 只发增量;`getSystemPrompt()` 不含 provider 层改写;S3 sink、skills/extensions 归因、写失败重试都未做)。

## 数据现状

- `D:/data/mianyang/yangzhou/` 有 2 个 **v1 遗留文件**(无 seq/sess/tier/turn,63 次工具调用只留了首尾)。用户倾向当废档,内容在 pi session jsonl 里没丢。W1 解析器可不兼容 v1。
- vault `D:/obsidian/projects/mianyang/` 只放文档(愿景/需求梳理/PRD),**不放记录**——已定不进 vault。

## 下一步(用户已定的方向)

0. **已完成(2026-12-08)**:仓 `jcwhmn/mianyang-cockpit`(公开);yangzhou 独立项目 `MIANYANG`,MIANYANG-1(需求与架构细化,挂 Release「原型 v0.1」,milestone「准备工作完成」门禁);两轮 grill 需求定型;**五份文档全部定稿,里程碑已达成**。路线拍板:严肃实现,无抛弃式原型;测试 = 后端 Kotest/MockK unit + integration,前端 vitest + Playwright(沿 chess/yangzhou)。
1. **下一步:W1(MIANYANG-3,解析器+摄取管线,In Progress 待开)**。W0 已完成(2026-12-08,commit 28d2d8b):后端 gradle 三模块(domain/persistence/api,Spring Boot 4.0.0/Kotlin 2.3.0/JDK25)+ Flyway V1(records/labels/record_labels)+ /api/health(integration test 用临时 sqlite 库;真实 DB 实测 `records:0` 绿);前端 Next.js 15/MUI 壳(端口 3100,build 绿)。已踩坑记档:spring-data-jdbc 无 sqlite 方言 → PersistenceConfig 借 `JdbcPostgresDialect.INSTANCE`(恰合 pg 迁移);Boot 4 的 TestRestTemplate 移位,用 RestTemplate + @LocalServerPort;test 任务须 useJUnitPlatform()。

## 工作约定(全局 AGENTS.md 之外本项目特有)

- 用户用中文交流;agent 可逆实现决策自主做,契约/格式变更要先问。
- PRD 里的【供否】标记 = 替用户做的倾向性判断,需用户确认。
- 实测优先:每改一版记录器都用真实 pi 会话跑一遍验证,别只靠语法检查。
- ponytail 模式活跃(full):最小改动,不做没要的功能。

## suggested skills

- `brainstorming` —— 若用户对产物提出新想法/新场景,先探意图再动手。
- `writing-plans` / `writing-plans` 之前先 `brainstorming` —— W0 开工前若要写实施计划。
- `tdd` —— web app 后端摄取/解析逻辑建议测试先行(yangzhou 的覆盖率门禁文化)。
- `ponytail` —— 已活跃,无需重调。
- `handoff` —— 本会话收尾时更新本文件。

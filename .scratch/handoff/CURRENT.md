# mianyang handoff · 2026-12-08

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。当前在做第 1 步:**pi extension 记录器**(已 v0.4,可用);第 2 步是前后端完全体的 web app(未开工)。

## 权威文档(先读,不要靠本 handoff 的转述)

- `D:/obsidian/projects/mianyang/` —— **文档全在这**:PRD(记录器契约)+ `cockpit-需求文档.md` v1.0、`cockpit-架构文档.md`、`cockpit-ADR.md`、`cockpit-开发流程.md`、`cockpit-设计文档.md`(W0–W5 切片表在 §7)。改任何格式前先读并同步。
- `D:/obsidian/projects/mianyang/愿景.md` / `需求梳理.md` —— 需求源头。
- `D:/code/mianyang/recorder/README.md` —— 记录器的装卸、配置、产物、已知局限。

## 当前状态

- **recorder v0.4**:已装、已实测。
- **mianyang-cockpit 后端**:W0/W1/W2 已合入 main。
- **mianyang-cockpit 前端**:W3 已合(PR #3,90ff1f7);三列时间线/重启线/model 切换;vitest 7 + Playwright 1 绿。
- **前端两个坑**:Next 16 不能把 `Link` 当函数传给 client 组件(`CardActionArea component={Link}` → 500,改用 `<Link>` 包 `CardContent`);`tsconfig` 的 `baseUrl` 已移除,只用 `paths`。浏览器直连 8090 需 CORS(`WebConfig`)。
  - W0(PR 骨架):gradle 三模块 + Flyway V1 + /api/health。commit 28d2d8b / 2ba629f。
  - W1(PR #1,1d7b559):`domain/RecordParser` + `persistence/RecordRepository` + `api/IngestService`(5s 扫描、幂等、.processed 30 天)。
  - W2(PR #2,9dac376):`domain/TimelineAssembler` + 4 个只读端点(/api/projects、sessions、timeline、records/{id}/detail)。
- **踩过的坑(必须记住)**:
  - HealthIntegrationTest 只覆盖了 DB、没覆盖 `record-dir` → 测试进程把 2598 个**生产** md 搬进临时库。已修:定时摄取拆到 `IngestScheduler` + `mianyang.ingest.scheduled`(测试 yml 关)+ 回归测试 `SchedulerDisabledInTests`;**任何新测试必须显式设置 `mianyang.record-dir` 到临时目录**。数据已按 project 归位恢复。
  - 真实数据里 **in 记录的 `turn` 可能指向更早的 in**;且 turn 字段不带 `.md` 后缀 → TimelineAssembler 用「in 自身 / 其余用 turn、统一去 .md」作分组键。
  - `tier=detail` 的 out 记录(纯工具调用轮)不会进中列——这是 recorder 的分层语义,不是 bug。
  - Kotlin 2.5.0 本机不可用(需 2.4.21);spring-data-jdbc 无 sqlite 方言 → 借 `JdbcPostgresDialect`;Boot 4 无 TestRestTemplate;test 任务须 `useJUnitPlatform()`;test 的 application.yml **整体遮蔽** main 的(不合并)。
- **数据现状**:`D:/data/mianyang/{yangzhou,mianyang}/` 真实 md 已全部恢复(1966 + 788 余);`.processed/` 空(除新摄取的);生产 DB `D:/data/mianyang/mianyang.db` 已删(测试残留的 0 行库),首次启动 Flyway 重建。


## 数据现状

- `D:/data/mianyang/yangzhou/` 有 2 个 **v1 遗留文件**(无 seq/sess/tier/turn,63 次工具调用只留了首尾)。用户倾向当废档,内容在 pi session jsonl 里没丢。W1 解析器可不兼容 v1。
- vault `D:/obsidian/projects/mianyang/` 只放文档(愿景/需求梳理/PRD),**不放记录**——已定不进 vault。

## 下一步(用户已定的方向)

0. **已完成(2026-12-08)**:仓 `jcwhmn/mianyang-cockpit`(公开);yangzhou 独立项目 `MIANYANG`,MIANYANG-1(需求与架构细化,挂 Release「原型 v0.1」,milestone「准备工作完成」门禁);两轮 grill 需求定型;**五份文档全部定稿,里程碑已达成**。路线拍板:严肃实现,无抛弃式原型;测试 = 后端 Kotest/MockK unit + integration,前端 vitest + Playwright(沿 chess/yangzhou)。
1. **下一阶段:W4 搜索(MIANYANG-6)+ W5 label/统计(MIANYANG-7)**,完成后 Release「原型 v0.1」完整。

## 跑起来看(W3 已可浏览)

```
cd mianyang-cockpit/backend  && ./gradlew :api:bootRun     # 8090,自动摄取 D:/data/mianyang
cd mianyang-cockpit/frontend && npm run dev                # 3100
```

入口:http://localhost:3100 → `/p/{project}` 会话列表(带 `pi 重启` 分隔线)→ `/p/{project}/s/{hash}` 三列时间线(时:分 | 我/agent | 展开 detail)。真实数据实测:2935 条记录 / 6 个会话。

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

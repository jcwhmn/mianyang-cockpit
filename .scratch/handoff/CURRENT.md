# mianyang handoff · 2026-12-09(W4/W5/W6 已完工)

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。第 1 步 **recorder**(pi extension,v0.4,可用);第 2 步 **mianyang-cockpit**(web 驾驶舱)——**W0–W5 全部合入 main**,时间线/搜索/label/统计都可用。Release「原型 v0.1」**尚未关闭**(用户 2026-12-09 拍板:等他的下一批要求)。

## 权威文档(先读,不要靠本 handoff 转述)

- `D:/obsidian/projects/mianyang/`:PRD、`cockpit-需求文档.md`、`cockpit-架构文档.md`、`cockpit-ADR.md`、`cockpit-开发流程.md`、`cockpit-设计文档.md`(§7 切片表、§3 API 形状已按实测同步)。
- `D:/code/mianyang/recorder/README.md`、`D:/code/mianyang/mianyang-cockpit/README.md`(运行/测试矩阵/API 清单)。
- 仓:https://github.com/jcwhmn/mianyang-cockpit(公开);PR #1–#5 已 squash 合入。

## 账本现状

- MIANYANG-1…8 全 **Done**(7 = W5,8 = W6 时间线可用性);Release「原型 v0.1」仍 open(刻意)。
- **Sprint 1 未激活**(`groups/{gid}/actions/start`);激活与否 = 排期决定,归用户。
- 里程碑「准备工作完成」「原型可用(时间线可看)」= completed。是否立「搜索/统计完全体」新里程碑 = 待用户拍板。

## 代码现状(本日新增/改动)

- **V2__fts.sql**:FTS5 `tokenize='trigram'`,external-content 指向 `records`,AFTER INSERT/DELETE/UPDATE 触发器同事务维护(delete 触发器带 `WHEN old.role <> 'wire'`),存量一次性回填。wire 不入索引。
- `domain/SearchIndex.kt`(接口 + SearchQuery/SearchHit/SearchResults,ADR-004 的 pg 迁移点)、`domain/Timeline.kt`(turnKey 公开、RecordRef/TimelineMessage 带 labels)。
- `persistence/FtsSearchIndex.kt`(≥3 字符走 FTS 短语,<3 字符退化 LIKE 并**按关键词裁 ≤240 字片段**)、`LabelRepository.kt`、`StatsRepository.kt`、`RecordRepository`(labels 批量取 + exists)。
- `api/SearchController.kt`(session→turn 分组)、`LabelController.kt`(CRUD/挂摘/标整轮)、`StatsController.kt`;`QueryController` 的详情带 labels。
- **W6(MIANYANG-8,PR #6)**:
  - 布局(用户四轮反馈后定稿,**按表格理解**):三列固定列宽 `120px | 1.3fr | 1.3fr`(主题与细节等宽),展开**不重排**。
    第一列 = 时:分 + `展开细节` + label 芯片 + `＋label`;第二列 = 主题(我/agent + model + 正文,不混控件);第三列 = 细节(展开后的 chips + 原文,顶部与主题平齐)。
    第二/三列之间是列边界分割线(每行第三列 `borderLeft` + `alignSelf: stretch`,收起时也是同宽空列,分割线位置恒定)。
    第三列高度随行拉伸(内部 `height:100%`,pre `flex:1 1 auto; minHeight:96`)**且 pre 无 maxHeight/竖向滚动条**——至少与主题平齐;细节短则 pre 撑满该行,细节长则由它决定整行高度(实测每个展开行 pre 底边 = 第三列底边 ≥ 第二列底边)。
  - 时间线窗口:`/api/sessions/{hash}/timeline?since=YYYY-MM-DD&all=true`,默认 since = 会话最近活动日(本机时区,不空页);响应带 `since`/`earlierTurns`;前端顶部 今天/昨天/日期/全部 + 首尾「↑ 再往前看(从 X 起)」。
- 前端:`app/search`(GET 表单过滤侧栏 + `<mark>` 切段渲染)、`app/stats`(表 + cost 占比条)、`app/labels`(CRUD)、`components/Nav.tsx`、`TimelineRow`(每条打标菜单、每轮「标整轮」)、`lib/snippet.ts`。
- 测试:后端 domain 18 + api 23;前端 vitest 9 + Playwright 1。全绿。

## 口径/坑(会再踩的)

- **JSON 里错误标志叫 `error`**:Jackson 把 Kotlin `isError` 序列化成 `error`;DTO 已按实际形状命名(前端 W3 起 error chip 因此一直没显示,已修并有契约测试)。查询参数仍叫 `isError`。
- **trigram 只索引 ≥3 字符**;两字中文词走 LIKE(全扫非 wire 的 ~1.7M 字,毫秒级)。片段必须裁短,否则工具输出几十万字撑爆响应。
- **label 改名走 id**,`record_labels` 无需动;`PUT /api/labels/{id}`(不用 PATCH——默认 RestTemplate 的 JDK 客户端不支持 PATCH)。
- **标整轮包含该轮 wire/tool/sys 记录**(数据模型不变,一次展开);搜索/时间线里 wire 不出现。
- **RestTemplate 会把已 %-编码的中文再编一次** → 测试里直接传中文,别手动 URLEncoder。
- 生产库已应用 V2(迁移前备份已删,可重建:回填 SELECT 在 V2 里)。DB 现 470MB(340M+ 是 wire 正文,不进索引)。
- Kotlin 必须 2.4.21;`GRADLE_USER_HOME=F:\repo\gradle`;任何 `@SpringBootTest` 必须把 `mianyang.record-dir` 指到临时目录(曾把生产记录搬空)。
- Next 16/MUI 9:不要把 `Link` 当函数传给 client 组件;MUI 组件不吃 `alignItems/flexWrap` 直接 prop(写 sx)。

## 数据现状

- `D:/data/mianyang/mianyang.db`:**3700+ 条**(recorder 正在记录当前这个会话,数字持续增长),2 个项目,多会话。
- `D:/data/mianyang/.processed/` 30 天缓冲;`~/.pi` jsonl 是不动的兜底。
- 实测搜索样例:`正确的分支` 命中 17 条 ~1ms;`分支`(两字)命中 108 条走 LIKE。

## 下一步(等用户)

1. 用户第二批要求:已交付第 1 条(细节独立行)与第 2 条(起始时间/向前翻页);他说"先这两条",后续还有。
2. 待拍板:是否立新里程碑 / 激活 Sprint 1(该 sprint 仍 planned,MIANYANG-8 已挂上)/ 关闭 Release 原型 v0.1。
3. backlog 候选:搜索分页(现 limit 200 无 offset)、时间线按轮分页(现按日期窗口,单日超大会话仍会一次全渲染)、SSE 自动刷新、e2e 覆盖搜索/统计页。

## 工作约定(全局 AGENTS.md 之外)

- 用户用中文;可逆实现决策自主做,契约/格式变更先问。
- PR 流程:代码切片走 `feat/MIANYANG-N-slug` + PR + squash。**本次 W4+W5 合成一个 PR(#4)**,因两切片共用 api.ts/layout/README 改动面,拆分要重复布线;后续切片仍按单票单 PR。
- 实测优先:每切片必须用 `D:/data/mianyang` 真实数据跑一遍。
- ponytail full:最小改动,不做没要的功能。
- 会话收口更新本文件。

## suggested skills

- `handoff` —— 收尾时更新本文件。
- `tdd` —— 下一批若再动搜索/统计 SQL 或前端交互。
- `code-review` —— 收口前对整个 cockpit 做一次 review(handoff 旧待办,可做)。
- `brainstorming` —— 用户提新需求时先探意图。
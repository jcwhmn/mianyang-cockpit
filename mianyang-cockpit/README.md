# mianyang-cockpit

pi 会话记录的 web 驾驶舱。**MIANYANG-20 起数据源 = pi session JSONL(`~/.pi/agent/sessions/--<cwd 转义>--/*.jsonl`)**,按 `(path, byte offset)` 增量 tail 摄取入 PostgreSQL;旧 `D:/data/mianyang/<project>/*.md`(recorder)不再消费、旧数据保留不删。分层表 `sessions/session_messages/session_blocks/tool_calls/session_usage` + 大块 `large_blobs`;时间线合并 session / flow actions / qa index 三路。设计见 `D:/obsidian/projects/mianyang/cockpit-设计文档.md` 与 `flow-engine-S2-cockpit-session.md`。

- 后端:Spring Boot 4.2 + Kotlin 2.4(注意:Kotlin 2.5 在本机 KGP+Gradle 组合下有 KotlinToolchains 实例化 bug,勿升),gradle 多模块 `domain/persistence/api`,Gradle wrapper 9.9.3
- 前端:Next.js 16 + React 19 + MUI 9 + TypeScript 7
- DB:共享 PostgreSQL 18.3(`localhost:5432`,库 `mianyang`,测试 `mianyang_test`;ADR-001 翻案),Flyway 管理

## 后端

```bash
cd mianyang-cockpit/backend

./gradlew build          # 编译 + unit/integration 测试全绿
./gradlew :api:test      # 只跑 api 模块测试
./gradlew :api:bootRun   # 启动(前台;首次启动自动 Flyway 建表)
```

- 入口点:**http://localhost:8090/api/health**(存活+记录数)
- API(全部只读,除 label 写操作):
  - `GET /api/projects` / `GET /api/projects/{project}/sessions` / `GET /api/records/{id}/detail?view=increment|request` —— detail 多带 `view`/`viewBody`/`wireRecordId`(increment = 这次调用新增的对话;request = payload 原文)
  - `GET /api/records/{id}/details?offset=&limit=&includeSys=` —— 第三列「工具链」分页(MIANYANG-12):该轮 detail 记录按 (ts,seq) 每页 `limit` 条(缺省 10、上限 50),只给头部 + 非 wire 正文;wire 的 `body` 为 null,点开走 `/raw`。`includeSys=true`(MIANYANG-13)含 sys 记录,缺省过滤;前端工具栏「sys」开关控制,URL `?sys=1` 记忆。分页后不再有「把整轮拼成一坨」的 `viewBody`(改前最大一轮 87MB/1.9s,改后 16KB/49ms)
  - `GET /api/projects/{project}/timeline?offset=&limit=&turn=&session=` —— **项目级跨会话时间线,按轮分页**(缺省最新 3 轮);`turn`/`session` 直达定位;响应带 `offset`/`totalTurns`/`hasOlder`/`hasNewer`,轮带自己的 `sessionHash`(重启线画表内)
  - `GET /api/records/{id}/raw` —— 正文原文,`text/plain`(wire 单条可达 2.5MB,超 512KB 已被 recorder 截断)
  - `GET /api/sessions/{hash}/timeline?since=YYYY-MM-DD&all=true` —— 默认停在会话最近活动日(不空页),`since` 指定窗口起点,`all=true` 看全量;响应带 `since` 与 `earlierTurns`(窗口之前还有几轮,前端「↑ 再往前看」用)
  - `GET /api/search?q=&project=&role=&isError=&label=&from=&to=&limit=` —— 结果按 session→turn 分组,`snippet` 用 `<mark>` 包裹命中
  - `GET /api/labels` · `POST /api/labels {name}` · `PUT /api/labels/{id} {name}` · `DELETE /api/labels/{id}`
  - `PUT /api/records/{rid}/labels/{lid}` · `DELETE /api/records/{rid}/labels/{lid}` · `POST /api/sessions/{hash}/turns/{turnKey}/labels/{lid}`(标整轮)
  - `GET /api/stats?from=&to=` —— 日×项目(cost/tokens/轮数/工具调用/失败率)+ 模型分布
  - `GET /api/tickets/{ticket}` —— 按票聚合(MIANYANG-20):该票全部 session + session/flow/qa 三路合并时间线;前端 `/tickets?ticket=...`
  - `GET /api/blobs/{id}` / `GET /api/records/{id}/raw` —— 大块工具输出的完整原文(懒加载;records.body 只存 ≤16KB 预览)
  - `POST /api/ingest/run` —— 手动跑一轮增量摄取(session JSONL + flow actions + qa index)
- 注意:JSON 里错误标志叫 **`error`**(Jackson 会把 Kotlin 的 `isError` 序列化成 `error`,DTO 直接按实际形状命名);查询参数仍叫 `isError`
- 全文搜索:`pg_trgm` gin 索引 + `LIKE '%q%' ESCAPE` 子串匹配(中文无需分词,两字词同样可用),snippet 由 Kotlin 裁段打 `<mark>`;wire 不入索引(V2 迁移用触发器同事务维护)
- 配置(`application.yml`):`mianyang.session-dir`(默认 `~/.pi/agent/sessions`)、`mianyang.flow-dir`(默认 `D:/data/mianyang/flow`)、`mianyang.qa-index-file`(默认 `D:/code/yangzhou-qa/.qa-runs/index.jsonl`)、`mianyang.ingest.blob-threshold`(默认 16384)
- 测试:integration test 用共享 PG 的 `mianyang_test` 库(fixture 逐表清空,hikari pool 3)+ 临时 session 目录(fixture `session-a6a1a0c3.jsonl`),不碰 `mianyang` 真库;`gradle --stop` 可清理残留 daemon
- 端口 8090 在 `api/src/main/resources/application.yml`

## 前端

```bash
cd mianyang-cockpit/frontend

npm install        # 首次
npm run build      # 构建验证(TypeScript 类型检查含在内)
npm run dev        # 开发模式
npm run test       # unit(vitest + jsdom)
npx playwright install chromium   # 首次跑 e2e 前装浏览器
npm run test:e2e   # e2e(需后端 8090 + 前端 3100 已启动且有真实数据)
```

- 入口点:
  - **http://localhost:3100** —— 项目列表
  - **/p/{project}** —— 会话列表(会话之间有 `pi 重启` 分隔线)
  - **/p/{project}/s/{sessionHash}** —— 三列时间线(表格语义,列宽固定 `120px | 1fr | 2fr`(第二列:第三列 = 1:2):时间+展开/label | 主题(我/agent+model+正文) | 细节(与主题并排、顶部平齐、高度随行拉伸,列边界有分割线));**中列不等于只等整轮**:轮内除 wire/sys 外全部成行——`in`(我)、`out overview`(agent 最终回复)、`out detail`(agent · 工具调用)、`tool`(tool · 工具名),detail 行正文截断 2000 字(完整内容走第三列);**会话页占满整页**(`Container maxWidth={false}`,列宽跟屏宽走),其余页仍 1200;展开的 detail 在第三列(顶部与主题平齐);日期只在换天处显示一次;每条可打/摘 label,每轮有「标整轮」;顶部有起始时间(今天/昨天/日期/全部)+「↑ 再往前看」+ 刷新(整页 reload)+ 第三列视图开关(增量/请求/工具链,缺省增量,`?view=` 记住)
  - **/search** —— 全文搜索 + 过滤侧栏(项目/role/成败/label/日期)
  - **/stats** —— 日×项目统计 + 模型分布
  - **/labels** —— label 增删改(改名按 id 级联到已有标注)
- API 地址默认 `http://localhost:8090`,可用 `NEXT_PUBLIC_API_BASE` 覆盖;浏览器直连需后端 CORS(`WebConfig` 已放行 3100)

## 测试矩阵

| 层 | 命令 | 覆盖 |
|---|---|---|
| 后端 unit | `./gradlew :domain:test` | 解析器(真实 fixture)、时间线装配 |
| 后端 integration | `./gradlew :api:test` | 摄取端到端(`mianyang_test` + 临时记录目录)、API 契约、Search(中文/两字回退/wire 排除/过滤组合)、Label(CRUD 级联/标整轮/时间线携带)、Stats(手算对账) |
| 前端 unit | `npm run test` | 时间格式、日期头插入、搜索片段切分 |
| 前端 e2e | `npm run test:e2e` | 项目 → 会话 → 时间线渲染 |

**纪律:任何后端测试都必须把 `mianyang.record-dir` 指到临时目录**(测试 yml 已兜底关闭定时摄取;曾有测试把生产记录搬进了临时库)。

## 启动顺序

**Docker(MIANYANG-62,推荐)**:cockpit 根目录 `rebuild.cmd` 一条命令 = 宿主编译(bootJar + next build)→ 打两个薄镜像 → `docker compose up -d`。会话数据走挂载(`~/.pi/agent/sessions`)、DB 走共享 PG,容器重建不丢;后端路径用环境变量覆盖(`SPRING_DATASOURCE_URL=jdbc:postgresql://host.docker.internal:5432/mianyang`、`SPRING_DATASOURCE_USERNAME`/`SPRING_DATASOURCE_PASSWORD`、`MIANYANG_SESSION_DIR=/sessions`、`MIANYANG_FLOW_DIR=/data/mianyang/flow`、`MIANYANG_QA_INDEX_FILE=/qa-runs/index.jsonl`)。Docker Hub 被墙时拉不了 JDK 构建镜像,故编译留在宿主(见各 Dockerfile 注释)。

前台窗口方式(调试用):

1. `./gradlew :api:bootRun`(后端,8090)
2. `npm run dev`(前端,3100) → 浏览器开 http://localhost:3100

# mianyang-cockpit

pi 会话记录的 web 驾驶舱。读取 `D:/data/mianyang/<project>/` 下 recorder 产生的 md,摄取入 sqlite,提供时间线浏览/全文搜索/统计(开发中,见 `D:/obsidian/projects/mianyang/cockpit-设计文档.md`)。

- 后端:Spring Boot 4.2 + Kotlin 2.4(注意:Kotlin 2.5 在本机 KGP+Gradle 组合下有 KotlinToolchains 实例化 bug,勿升),gradle 多模块 `domain/persistence/api`,Gradle wrapper 9.9.3
- 前端:Next.js 16 + React 19 + MUI 9 + TypeScript 7
- DB:sqlite `D:/data/mianyang/mianyang.db`,Flyway 管理;SQL 全 ANSI 可移植(ADR-001,pg 迁移预留)

## 后端

```bash
cd mianyang-cockpit/backend

./gradlew build          # 编译 + unit/integration 测试全绿
./gradlew :api:test      # 只跑 api 模块测试
./gradlew :api:bootRun   # 启动(前台;首次启动自动 Flyway 建表)
```

- 入口点:**http://localhost:8090/api/health**(存活+记录数;摄取/时间线 API 随 W1/W2 落位)
- 测试:integration test 用临时 sqlite 库,不碰真实 DB;`gradle --stop` 可清理残留 daemon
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
  - **/p/{project}/s/{sessionHash}** —— 三列时间线(时:分 | 我/agent 对话 | 展开细节);日期只在换天处显示一次
- API 地址默认 `http://localhost:8090`,可用 `NEXT_PUBLIC_API_BASE` 覆盖;浏览器直连需后端 CORS(`WebConfig` 已放行 3100)

## 测试矩阵

| 层 | 命令 | 覆盖 |
|---|---|---|
| 后端 unit | `./gradlew :domain:test` | 解析器(真实 fixture)、时间线装配 |
| 后端 integration | `./gradlew :api:test` | 摄取端到端(临时 sqlite + 临时记录目录)、API 契约 |
| 前端 unit | `npm run test` | 时间格式、日期头插入逻辑 |
| 前端 e2e | `npm run test:e2e` | 项目 → 会话 → 时间线渲染 |

**纪律:任何后端测试都必须把 `mianyang.record-dir` 指到临时目录**(测试 yml 已兜底关闭定时摄取;曾有测试把生产记录搬进了临时库)。

## 启动顺序

1. `./gradlew :api:bootRun`(后端,8090)
2. `npm run dev`(前端,3100) → 浏览器开 http://localhost:3100

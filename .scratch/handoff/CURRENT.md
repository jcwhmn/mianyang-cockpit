# mianyang handoff · 2026-12-08

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。当前在做第 1 步:**pi extension 记录器**(已 v0.4,可用);第 2 步是前后端完全体的 web app(未开工)。

## 权威文档(先读,不要靠本 handoff 的转述)

- `D:/obsidian/projects/mianyang/PRD-记录与监控.md` —— **契约与规格的单一真相**:目录/key 布局(§1.2)、单文件形状(§1.3)、事件映射(§2)、web app 架构(§3)、两步走切片(§5)、风险(§6)、待拍板清单(§7)。**改任何格式前先读它并同步更新它。**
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

1. **用户要亲自看产物给意见**(PRD §5 第 1 步的 4 个问题):两层分法对不对、字段够不够、文件碎度忍不忍、要不要现在加 skills/extensions/item 字段。等他反馈,别抢跑。
2. 反馈后:**W0 web app 骨架**。架构已定(PRD §3.1):Spring Boot 4 + Kotlin 多模块(`api`/`domain`/`persistence`)后端 + Next.js 15/React 19/MUI 前端 + sqlite(`org.xerial:sqlite-jdbc`,手写 SQL 不用 JPA),DB 放 `D:/data/mianyang/mianyang.db`,后端是唯一写者(WatchService 摄取),前端只读 API。切片 W0–W5 见 PRD §5。
3. 当前 `D:/code/mianyang` **还不是 git 仓**(只有 recorder 子目录)——开工 web app 前应先 `git init` 并把 recorder 提交进去。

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

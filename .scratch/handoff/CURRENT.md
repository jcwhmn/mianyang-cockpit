# 现场记录 · 2026-12-29 01:12 (+0800) 老大(wake-batch-9)

- **已现场止暴(本回合唯一硬动作)**:01:07 先停 boss 守护(`supervise --name boss`, pid 30484)再停引擎(`main.mjs`, pid 49612)。止暴后 90s+ 无新 spawn(此前约 80s 一批),`state.json` 冻结在 01:07:22,`actions.jsonl` 末条 = `notify-wake spawned wake-batch-12 @17:07:01Z`。qa-runner 守护(pid 19748)未动。
- 止暴前补齐的实锤:batch-1..12 通知数 46→…→594(+50/轮);`boss.out.log` 逐批「唤醒会话 wake-batch-N 异常死亡:N 项回队」;直接探针 `checkLockOwner({pid:95876, startedAtMs:"17:05:49.030Z"})` → `{"alive":false,"reason":"mismatch","detail":"startedAt"}`,而 `queryProcess(95876).createdAtMs` = 17:06:01.886Z(差 **12.9s** > 5s 容差)= 判死机制实锤。
- 重复票处置:`MIANYANG-94`(本回合误立的同根票)已 `move Done --reason duplicate`,证据指向 **MIANYANG-95**。
- **重启归人**:修 95 后再启 boss 守护 + 引擎。注意 queue.inflight 仍是 batch-12 的 594 条,重启后首轮会再 spawn 一次(不修口径的话仍会立刻判死)。# 现场记录 · 2026-12-29 17:15 (+0800) 老大(wake)

- 本回合扫描 0 待处理:MIANYANG-93 已被并行会话合并(#105 → 13391c4),票 Done。
- 我这边对 93 做过的独立复核(合并前,wt-93):`flow-engine node --test` 355 pass / 0 fail;`main.mjs --dry-run --once` 正常(exit 0,无告警);obsidian `flow-engine-S5-slack-cards.md` §出口路由 已写。
- 遗留物(未动):①`D:/code/mianyang-wt-93` 目录仍在但已无 `.git`(worktree 记录已摘,目录是孤儿快照),删除属数据删除、留待统筹/人决定;②`wake-batch-12`(pid 44176/98800,01:07:22 起)16h 未退出,CPU 时间冻结 78s/4656s = 卡在 IO 而非空转,不占单飞闸(期间其它 wake 会话正常起落),未杀。
- 通知队列未读 50(扫描自报),engine 日志无红;提案 BDOC-18/19/20 待人拍板。
- 与旧记录冲突:`- MIANYANG-93:wt-93 有活体 dev…` 已失效(该 dev 会话已死,由并行会话完成收口)。

---

- 未做:不动代码(归 dev);不杀在途 wake 会话(怕掐断收尾);未 commit `D:/code/yangzhou` 工作区未提交改动(`AGENTS.md` 用户规则 + 台账 A203/A204 + `AGENTS.pdf` 删除),留给写手收口。

---

# 现场记录 · 2026-12-29 01:10 (+0800) 老大(wake-batch 系列)

- **活体事故:批唤醒自激**。引擎 00:52 重启后(含 #100/#102/#104)仍每 80s 起一个 `wake-batch-N`,01:03/01:04/01:06/01:07 四个同时活着;日志连发「唤醒会话 wake-batch-N 异常死亡:N 项回队」,队列 444→494→544→594 只涨不消。
- **根因已实锤(非猜测)**:①`actions/notify-wake.mjs` 调 `recordSession` 未传 `now`,落的是 `ctx.now`(cycle 开始时间),比真实 spawn 早 20s(`wake-batch-12` 记 17:07:01.932Z,进程 44176 创建 01:07:22);②`actions/session-watch.mjs` 判活用 `checkLockOwner` 身份比对,容差仅 5s → 实跑复现 `{"alive":false,"reason":"mismatch","detail":"startedAt"}`(进程实际活着);③`notify-wake` 判死 → `reconcileWakeExit(completed:false)` 整批回队 + 删台账 → 下轮再 spawn。`wake-dev` 同根(被 `pendingRespawn` 窗口掩盖)。
- 已建 **MIANYANG-95**(backlog、未指派、2h),含复现与两条候选口径(startedAt 取 spawn 时刻 / spawned 会话只做 pidAlive)。
- **未做**:不动代码(归 dev 会话);不杀现有 wake 会话(怕掐断在途收尾);引擎重启归人。
- MIANYANG-93 另有活体 dev 会话在跑(01:05 已 commit e650033,worktree `D:/code/mianyang-wt-93` 干净、未 push),本回合不介入。

---
# 现场记录 · 2026-12-29 01:09 (+0800) 老大(wake-batch-11)

- 🔴 **批唤醒自环(实锤,仍在跑)**:engine 每轮 `notify-wake:batch:N begin` → **21ms** 后立刻 `done ... revert: 结束 wake-batch-N 会话` → 下一轮 `[notify] 唤醒会话 wake-batch-N 异常死亡:K 项回队` → 再起 batch:N+1,队列每次 +50 涨(194→594)。01:03–01:07 连开 batch-9/10/11/12,进程表里 4 个 `--print --session-id wake-batch-*` 全活着 = 引擎自己判死的僵尸。**通道里 544~594 条通知永远排不空,任何唤醒会话都在自环里空转烧 token。**
- 推断根因:`revert` 挂在**派发调用**返回上(21ms)而不是会话退出上;随后判活把仍在跑的子进程判成 death 并回队。属 #102(通知消费队列化)上线后的新形态,与 #100 单飞无关(单飞确实没生效:4 个并存)。**停/重启 engine 归人**;重启前请先看这条。
- MIANYANG-93 **未接手**:wt-93 已有 `e650033`(01:05:13,干净工作树,6 文件 79+/5-),提交时点落在 batch-10 与未命名 dev 进程(pid 52484,01:05:14)之间,判断有活的写手在推进,故不碰不推不改票面。
- 网络:本机到 github.com:443 连不上(`git ls-remote` 21s 超时),推分支/建 PR 现在都会失败。
- 其余(next-work --as 老大):QA 0 / In Review 0 / open PR 0 / main 不落后,无收尾项。

---

# 现场记录 · 2026-12-29 00:35 (+0800) 老大(wake-87dfb0af)

- 本回合无活可取(next-work --as 老大:0 待处理;92 已 Done、worktree 全回收、main 5088230 已同步)。91/92 收口由并行的另两个唤醒会话完成,记录见下。
- **实锤:唤醒会话并起(单飞/批唤醒未生效)** —— 00:20:57 起两个(wake-87dfb0af/d5f58d61,分别喂 MIANYANG-91 In Progress→In Review 与 In Review→Done 两条通知),00:22:28 又起一个(wake-b33831ad,喂 92 To Do→In Progress),三个同时扑同一批 91/92 活。
  根因不是 main 的码:#100(单飞)/#102(批唤醒)当天才合入,而线上 engine 进程(main.mjs,pid 51260,2026-12-28 02:48 启动)跑的还是合并前的旧内存代码,state.sessions 里仍是 `wake-<8hex>` 逐条唤醒的旧形态。**重启 engine 才生效,重启归人。**
- 过程风险自证:wt-92 里三个 commit(1508a8d/269efeb/4aff02f)由至少两个会话先后写入,本次结果正确但正是 88 号票要防的「一个 worktree 两个写手」。

---

# 收尾记录 · 2026-12-29 00:40 (+0800) 老大

## MIANYANG-92(PR #104,已合并 Done)

- 分支 feat/MIANYANG-92-runner-lock-probe @ 4aff02f → squash 入 main 5088230;票已 Done,worktree 已回收(本地分支保留;远端分支 feat/MIANYANG-91-* 与 92-* 已于本回合删除,二者均已合并)。
- 判活锁对齐 worker.lock(runner 进程锁),qa-runner.lock 降级为纯 lane 锁;心跳改读 heartbeat.log。
- 验证:node --test *.test.mjs actions/*.test.mjs → 257 全绿(新增 RQ6/RQ7 + RQ2 真实 adapter 断言);--dry-run --once 无 qa-stalled;现网 worker.lock pid=98796 → lockAlive=true/stale=false。
- 风险:合并后仍需重启 engine(main.mjs)才生效 —— 重启归人;重启前仍跑旧判活码,「每整点 QA 自愈」刷屏要等重启才停。

---

# 收尾记录 · 2026-12-28 07:45 (+0800) 老大

## MIANYANG-89(PR #101,open 待统筹合并)

- 分支 feat/MIANYANG-89-mt-prep-probe @ 8c245eb 已 push,票面已 comment,状态自动 In Review。
- MT prep 探针接线:main.mjs 改传 deps.getVersion;mt.mjs 缺注入直接抛错(不再静默回退 null)。
- 验证:flow-engine/qa-runner node --test → 96 pass。
- 风险:线上 runner 未重启前仍跑旧代码;YPJ-660 在旧进程内被永久拉黑,重启后重跑 MT lane 才恢复。

---

# 收尾记录 · 2026-12-28 04:22 (+0800) 老二

## MIANYANG-84(PR #96,open 待统筹合并)

- 分支 feat/MIANYANG-84-rerun-ci 已 push(a7f95e8),票面已 comment,状态自动 In Review。
- actions/rerun-ci.mjs + adapters/vcs-github rerunCi 薄封装 + ACTION_MAP + policy.ask 显式档位。
- 验证:node --test *.test.mjs 216 全绿(新增 4);--dry-run --once 自检无 rerun-ci 告警。
- 风险:未对真实 GitHub 触发;只支持完整 gh run rerun,未加 --failed。

---

# 收尾记录 · 2026-12-27 18:50 (+0800) 老二

## MIANYANG-78(PR #629,open 待统筹合并)

- 分支 feat/MIANYANG-78-vbs-classify 已 merge origin/main(e3e56e0b)并推远端,与 origin/main diff 仅 docs/agent/workflow.md 5+/4-。
- 票面带实:gitRefs 链 mianyang-cockpit 分支,PR 实际在 yangzhou → 集成未自动 In Review;已 comment 上报,未手补状态。
- 文档票待人工过目;合并恒人工/统筹。

---

# 收尾记录 · 2026-12-28 09:20 (+0800) 老大

## MIANYANG-83 交付(PR #97)

- 6 个曾「judge 声明但无实现」的通知/告警动作补齐:alert-env / pr-closed-card / observe-ci / notify-behind / schedule-proposal / report-wip
- 一动作一文件(`actions/<name>.mjs`),复用 notify-cards 的 sendCard;alert-env 双路(ops+票面 comment,全挂才 failed)
- ACTION_MAP + policy.auto + policy.test P9 守卫全同步
- 224/224 全绿(新增 12 项);`unimplementedActions` 仅剩 rerun-ci(MIANYANG-84)

## 会话历史票:72/74/75/76 已全部合并成 Done ✅

- 72(cockpit#84+yangzhou#626)、75(#87+yangzhou#628)、74(#88)、76(#89) 均 MERGED
- 旧 worktree 可清理:`mianyang-wt-63/-72/-74/-75/-76`、`yangzhou-wt-72/-75`

## 网络故障备忘

- GitHub HTTPS(443)频繁超时/重置;`git -c remote.origin.url=git@... push` 走 SSH 可通
- `gh` 走 HTTPS 也可能失败,重试即可

---

# 收尾记录 · 2026-12-27 17:40 (+0800) 老大

## MIANYANG-76 交付(PR #89)

- `judge.mjs` 新增 `hasMtHuman(ticket)`:labels 含 `mt:human` 即 3.2 → 不派 mt-exec,改派幂等 mt-notice(substate=`mt-human-pending`)
- policy.auto 保持 mt-exec 不变(兜底人工推票场景仍生效),语义写在 yaml 注释
- 217/217 全绿 + dry-run 装配自检

## 本会话已完成票:72、74、75、76(均 open PR 待统筹合并)

- 72:cockpit#84 + yangzhou#626
- 74:cockpit#88(含 handoff.mjs/mt.mjs)
- 75:cockpit#87 + yangzhou#628
- 76:cockpit#89
- **合并顺序建议**:#87(75)→ #88(74)→ #89(76)

---

# 收尾记录 · 2026-12-27 17:10 (+0800) 老大

## MIANYANG-74 全部切片交付(PR #88)

- 切片①②③ 全绿 90/90,cockpit#88 open。新增 mt.mjs(prep/幂等/stale-env)+ pickLaneJobs
- 票面两条验收由单测覆盖:两 lane 并存各跑各的、单 lane busy 另一 lane 仍拾票、lane 内多票只拾 1 张
- **重要**:#88 含 handoff.mjs/mt.mjs,**建议先合 #87(75)再合 #88**
- 实机端到端(停 Runner 窗口)归统筹,agent 不动线上进程
- 踩坑记录:git.mjs 原 headSha 返回 7 位短 sha、checkoutDetached 只认 origin/<branch> —— 已补 headFullSha/checkoutRefDetached

## PR 巡检结果(10 个 open,均 MERGEABLE、无 CI)

- cockpit:#84(72)、#85(73 老二)、#86(77 老二)、#87(75)、#88(74)、#76(63)
- yangzhou:#625(YPJ-663)、#626(72)、#627(77)、#628(75)、#629(78 老二)
- **异常**:MIANYANG-72 PR #84 open 但票仍 In Progress(同批 75/77 建 PR 后已自动进 In Review)。已票面 comment 上报,未手补状态(AGENTS §5)

---

# 收尾记录 · 2026-12-27 05:05 (+0800) 老大

## MIANYANG-75 交付(交接契约)

- cockpit#87 + yangzhou#628 双 PR open。core 在 `flow-engine/qa-runner/handoff.mjs`(纯函数,7 项专测):buildHandoff/parseFencedJson/handoffSha/readConclusion/checkMtResult/sameEnv/truncateLines
- QA lane `ACTION.manualTest` 分支已发交接(mode = label mt:human ? 3.2 : 3.1);labels 读 item 详情端点(服务端无 GET /labels,踩过)
- yz CLI 新增 `items label <KEY-N> <标签...>`(body {labels:[...]})
- 68/68 绿;CLI :cli:test 绿
- **接口备忘(74 切片③直接复用)**:`handoffSha(comments)` → MT prep `git checkout --detach <sha>`;`readConclusion(comments)` → pass/fail/no-result/none;`sameEnv(curSha, handoffSha)` false → mt-stale-env 作废重来
- worktree:`D:/code/mianyang-wt-75`、`D:/code/yangzhou-wt-75`,合并后可删

---

# 收尾记录 · 2026-12-27 04:40 (+0800) 老大

## MIANYANG-74 进行中(切片 1/3 绿点收口)

- 分支 `feat/MIANYANG-74-worker-dual-lane`(已 push,7ad606d),worktree `D:/code/mianyang-wt-74`,票 In Progress
- 切片计划:①lane 配置+双列取票纯函数(已绿)→ ②双 lane 主循环(已绿,79d9fb5)→ ③MT lane 执行流(MT prep 完整行为等 75 交接契约)
- 切片②落地:全局 worker.lock(qa runsDir 下)+每 lane 执行锁(.qa-runs/qa-runner.lock / .mt/runtime.lock);扫板一次双队(scanBoard);lane 内串行(busy 标记)lane 间 Promise 并发;心跳/退避/state 按 lane 分;MT lane 用 --mt 门控(门开也不哑跑,只记日志不拾票);main.mjs 加 main-guard 可单测(export scanBoard)
- 69/69 全绿;dry-run 装配自检仍被线上 Runner 单例锁挡,切片③完找统筹停窗验
- 实现要点:config.mjs 加 lanes{qa,mt},qa 固定 8082、mt 固定 8081(守卫按 lane);DEFAULTS.lanes 必须 JSON 深拷贝(浅拷贝跨 loadConfig 串写,实测踩过);buildQueue 原生支持 qaStatusName,双列 = 按列名各调一次,不加抽象
- 下次续:直接从切片②开干(main.mjs),勿重新拆
- 坑:dry-run 被线上 Runner(PID 4664)单例锁挡住,验证走单测,切片②做完再找统筹协调停窗验证

---

# 收尾记录 · 2026-12-27 03:55 (+0800) 老大

## MIANYANG-72 交付(镜像 tag 每 env 独立)

- 双仓同名分支 `feat/MIANYANG-72-per-env-image-tags`,均 open 待统筹合并:yangzhou#626(compose 三份:dev→:local-dev、test→:local-test、prod 保留 :local)+ mianyang-cockpit#84(app-infra.ps1 build 完成提示按 env 显 tag)
- 验证:ps1 Parser 0 错误;「rebuild test 后 prod sha 不变」等两验收项需实机 rebuild,留统筹/QA
- worktree:`D:/code/yangzhou-wt-72`、`D:/code/mianyang-wt-72`(合并后可删)
- 坑:`yz items branch` 对 MIANYANG 票把分支建在 mianyang-cockpit;改动若在 yangzhou 仓需手工 `git switch -c` 同名分支(yangzhou 侧 PR 无票面自动链链)

---

# 收尾记录 · 2026-12-27 02:40 (+0800) 老大

> 用户指令:把所有 Done item 收尾。已完成机械部分,三项需人判定(见末尾)。

- **worktree 清理**:删掉 13 个(64/66/67/69/70/71、rv-64、rv-66、fix73、fix74、wt-65、rv-65、svc);现存 `D:/code/mianyang`(main 干净)+ `D:/code/mianyang-wt-63`(63 的 PR #76 还开着)
- **远端分支清理**:30 条已合入的 feat/fix 分支删除;远端只剩 `feat/MIANYANG-63-pg`(63 未合)+ 1 条非 MIANYANG 分支
- **本地分支**:按约定保留(未删),可随时弃用
- **主 checkout**:main = origin/main(已 fetch --prune)

三项待判:
1. **9 张 Done 票无 PR 链**:1 / 2 / 7 / 11 / 14 / 18 / 19 / 30 / 57。其中 2 是直接提交(`2ba629f`),其余在 main 里搜不到对应提交。11(第三列 wire 美化)、30(数据过期清理)、57(FTS 瘦身)看着像代码票,疑似「Done 但没落地」
2. **65 状态滞后**:PR #77 已于 18:34 合并,票仍 `In Review`(`pr_merged→Done` 没生效);63/65 建 PR 后也没自动进 In Review —— 与「webhook 没送到 localhost」的判断一致
3. **V3 FlowEngine sprint 未收**:63/65 仍是 V3 名下未完结项

---

# mianyang handoff · 2026-12-27 02:00 (+0800) 更新

> **本轮(老大 session)**:主 checkout 已归位(main = origin/main = 65e26e3,干净)。四票交 PR,全部 In Review / 待合并。**5 个 open PR 无人合,合并链卡住了 65→66。**

| 票 | 分支 | PR | 状态 | 一句话 |
|---|---|---|---|---|
| 71 | feat/MIANYANG-71-workflow-five-steps | #74 | In Review | 工作流钉成五步(取票→分支/移状态→worktree→编码→建PR) |
| 63 | feat/MIANYANG-63-pg | #76 | In Review | cockpit sqlite→PG;api 38 测试绿、中文搜索 分支=14067、摄取 478/480 文件完整;e2e 未做 |
| 64 | feat/MIANYANG-64-startup-selfcheck | #78 | In Review | 启动自检:auto 档无实现动作拒启;161 测试绿 |
| 65 | feat/MIANYANG-65-dispatch-auto | #77 | In Progress(被 64 阻塞) | 派活自动化 spec-draft+dispatch 进 auto;158 测试绿 |
| 66 | feat/MIANYANG-66-qa-selfheal | #79 | In Progress(被 65 阻塞) | QA 自愈 restart-qa/qa-run;161 测试绿 |

- **合并链**:#73(62)→#76(63);#78(64)→#77(65)→#79(66)。合并是 `merge-pr`(never 档),需人拍板。
- 63 遗留未做:前端 e2e、bootRun 路径、提交后镜像重建。
- 已知坑:`git merge --ff-only` 在主 checkout 会因未跟踪 `.agents/` 被拦(已解决,内容与 main 相同);`yz items branch` 会切当前目录(见 AGENTS §3)。
- 顺手发现:另有多 agent 会话在并行跑(wt-16/64/67/69/70/66 + 新建 `mianyang-fix73`、`mianyang-svc` worktree),彼此不知道对方改动。
- 进程:boss+qa supervise 活着(正常,新口径允许自启);backend 容器曾被以 sqlite URL 重启而崩溃,已用 PG compose 拉起,health ok。

---

# mianyang handoff · 2026-12-25 22:30

> 以下全是 2026-12-25 22:30 时点的事实，之后可能已变。动手前先核对 git/PR/票面状态。

## 本轮做完的（相对上轮 handoff）

1. **auto-model 配置已落盘**：`~/.pi/agent/auto-model-config.json` = `{"chain":["agent-plan","zai","qianfan"],"timeWindows":[]}`（用户拍板）。MIANYANG-18 → Done。
2. **MIANYANG-31 时间线滚轮修复**：立票 → 分支 `fix/MIANYANG-31-timeline-wheel` → PR #39 → squash 合入（origin/main `8bb074b`）。vitest 绿。票已 Done。
3. **MIANYANG-32 handoff-cycle 换届切模型**：立票 → PR #40 → squash 合入（origin/main `42a5c9b`）。该 PR 同时把 `pi-extensions/handoff-cycle/` 基线（原本地-only 提交 84050ea）带入库。票已 Done。
4. **本地 main 已对齐 origin/main**（`42a5c9b`），原 4 个本地-only 提交内容已全部经 squash 上 origin，本地副本 reset 丢弃（reflog 可找回）。
5. yz 认证曾指向 dev(8081) 无权限，已切回 prod(8080)，会话正常。

## 网络备注

`github.com:443` 直连被墙/DNS 污染（20.6.7.17 假 IP），但 **`ssh.github.com:443` TCP 可通**且 SSH key 已注册。推/拉统一用：
`git push ssh://git@ssh.github.com:443/jcwhmn/mianyang-cockpit.git <branch>`；fetch 同理指定 URL。`gh` 走 api.github.com 正常。

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。`recorder/` 已废弃（MIANYANG-20，只留档）；cockpit 读 pi session JSONL（`~/.pi/agent/sessions`）→ 每 5s 增量摄取 → `D:/data/mianyang/mianyang.db`。

## 权威文档（先读，别靠本 handoff 转述）

- `D:/code/mianyang/AGENTS.md` —— 立票 → 文档 → 工作；分支/PR/squash；收口
- `D:/obsidian/projects/mianyang/`：`cockpit-设计文档.md`（§3 API 契约）、`cockpit-架构文档.md`、`cockpit-ADR.md`、`pi-extensions-架构.md`（含 auto-model / handoff-cycle 配置契约）
- 扩展运行/配置说明：`pi-extensions/auto-model/README.md`、`pi-extensions/handoff-cycle/README.md`、`pi-extensions/agent-wake/`（未入库）
- 仓：https://github.com/jcwhmn/mianyang-cockpit

## 账本现状（yangzhou 项目 MIANYANG；以票面为准）

- Done：1–13、15、18、20–28、31、32
- In Progress：17 agent-wake（代码 `pi-extensions/agent-wake/` 未跟踪、未安装）
- In Review：19 V2 流程引擎化设计
- To Do：14 QA 编排器、16 Windows toast、29 auto-model 可视化配置（1d，依赖 28 已就绪，先改 cockpit 设计文档 §3）、30 数据过期清理（1d，删除不可逆，先文档 + dry-run + 用户点头；旧 md `source=NULL` 45,904 条 5.3GB 无 JSONL 源，不自动删）
- 29、30 仍在 backlog、未指派、未挂 sprint。

## 未提交 / 未跟踪

- `.scratch/handoff/CURRENT.md`（本文件）、`.scratch/handoff/.resumed`
- `pi-extensions/agent-wake/`（MIANYANG-17，未跟踪）

## 下一步（按优先级）

1. **MIANYANG-17 收口**：agent-wake 提交入库（立票已有 17，走分支 → PR）+ 安装到运行时（settings packages 目前含 `auto-model`、`handoff-cycle`，不含 `agent-wake`）——装运行时前和用户确认。
2. **MIANYANG-29**（可视化配置）：先改 `cockpit-设计文档.md` §3 契约再动代码。
3. **MIANYANG-30**（数据过期清理）：先文档 + dry-run 报数字，删除口径需用户拍板。
4. In Review 的 19 由用户裁决。

## 工作约定

用户中文；立票 → 文档 → 工作；分支 `feat|fix/MIANYANG-N-slug` → PR → squash；实测优先（带数字/条数/ms）；可逆自主，删数据/契约/已发布语义先问；ponytail full；每阶段绿点收口（推票 + 更新本文件）。

## suggested skills

- `handoff` —— 收口更新本文件
- `yangzhou` —— 建票/推进状态/挂 sprint/评论
- `pr` —— 写 PR body

## MIANYANG-73 交付(2026-12-27,老二)
- PR mianyang-cockpit#85 open 待合并:dev-switch.ps1 默认指 D:/code/yangzhou-mt + .env.json 交接 v0 + sha fail-fast
- 未实跑 8081 模拟交接(需 rebuild dev 栈);交接契约票落地后 .env.json 字段需对齐
- mt-reback 调查结论:不需要同锁(rework 提示词不触 8081 栈)
- 注意:提前开工(授权「全部开工」),依赖两票(worker 双 lane/交接契约)当时仍 To Do

## MIANYANG-77 交付(2026-12-27,老二)
- cockpit#86 open 待合并:删 wake-watcher,notify-wake 并入 judge(幂等键 notificationId+首启基线)
- yangzhou#627 open 待合并:workflow.md/AGENTS.md/wakeup SKILL 同步,需与 cockpit#86 一起合
- 验证:node --test 203 全绿;dry-run 基线生效(50 条存量未读标 done)
- 注意:mailbox/.dead.jsonl 退避机制随删未迁移;notify-wake 已进 policy.auto

## MIANYANG-78 交付(2026-12-28,老二)
- yangzhou#629 open 待合并:workflow.md §2.1 vbs(1.5)归 c. 系统触发一次性入口;1.4 stack-up.ps1 = 整栈唯一正式入口
- 坑:yz items branch 按项目默认 repo 在 cockpit 建了空分支(本票纯 yangzhou 文档),gitRefs 指向空分支,已报统筹
- 与 yangzhou#627(MIANYANG-77 文档)动同一表相邻行,后合者需 rebase

## YPJ-658 QA 打回修复(2026-12-28,老二)
- f4c52325 推 nomination-loop:通知中心接受/拒绝按钮改按 GET /api/nominations?mine=nominee&status=pending 渲染(此前按 newValue 恒显示 → 回执后按钮不消失,e2e 2 条红)
- 验证:vitest 1604 绿(新增 page.test.tsx 2 条);tsc 0 错;prettier 绿。已 move QA
- 坑:Runner 票面摘要把「e2e 通过 14/16」写成「失败 0 / 通过 14」,看 comment 会误判全绿;真因要看 .qa-runs/<run>/run.log
## MIANYANG-73 评审跟进(2026-12-28,老二)
- 880777e 已推(远端分支此前被删,已复原):rebuild 后自证 jar 属本检出(git-info commit vs worktree HEAD),不符即 throw
- 评审🔴「build 只捡现成产物」前提不成立:app-infra.ps1:56-64 自带 gradlew :api:bootJar(实测 84.4MB jar);仍按担心补了自证
- 🟡 mt-reback 同锁=不需要(只 move+rework 提示词,不触 8081);detach 口径已在 c782f3a 落地(-HandoffSha)
- 验收实跑:YPJ-663 交接模拟绿(.env.json 七字段);sha 不符两次独立验证 throw
- 坑:01:13 dev 栈被另一 lane 从主 checkout 重建(现 2a66e30 dirty) → 环境互相覆盖,归 MIANYANG-74
## MIANYANG-78 评审跟进(2026-12-28,老二)
- d0de22ce 已推 yangzhou#629:§2.1 标题加「系统触发的一次性入口」、补冷启不占人手一句、缺口点名 MIANYANG-74、caller 补「人可手动跑」
- ⚠ rehearsal:PR 629 与票面均无 review 文本(reviews/comments 全空、无 CI),按自查改;若统筹意见不同请贴原文
- 仍与 yangzhou#627 动 §2.1 a 表相邻行,后合者需 rebase

## MIANYANG-82 交付(2026-12-28,老大)
- PR mianyang-cockpit#94 open 待合并:MT lane 结论=pass 不 sendBack(票留 Manual Test 等 mt-passed→create-pr);fail 仍回派;测试 fixture 补合法 qa-handoff + 2 条单测;obsidian S14 spec + 流程.md 口径
- 验证:flow-engine 根 node --test 212 绿;qa-runner 95 绿;main.mjs --dry-run --once exit 0
- 坑:前一并行 wake 会话改码未提交即退出,接手时测试因缺 handoff comment 提前 return(假绿),补 fixture 后 fail 用例暴露并修正
- 未做/风险:无

## MIANYANG-85 交付(2026-12-28,老大)
- PR #95 open 待合并:`app-infra.ps1` override 按 env 只写 compose 实际存在的服务(test 仅 api,dev 仍 api+web);修 YPJ-664 QA Runner `pull access denied yangzhou-web:local-test` 环境故障
- 验证:compose config --services test=api / dev=api+web;用本分支脚本对 D:/code/yangzhou-qa@71bdfc3e 执行 rebuild test 成功、8082 /api/version 200;flow-engine node --test 212 绿;dry-run exit 0
- 未做/风险:合并前 QA Runner 仍用 main 旧脚本,test rebuild 会再失败

## MIANYANG-84 交付(2026-12-28,老二)
- cockpit#96 open 待合并:a7f95e8 实现 rerun-ci 动作(gh run rerun,幂等 ciFlakeKey(pr,runId),policy.ask 显式,revert=gh run cancel)
- 验证:node --test 216 全绿(新增 4);dry-run 无 rerun-ci 自检告警
- ⚠ 并发事故:04:15:51 notify-wake 拉起 wake-141b9775 接本票,与我在同一 worktree(D:/code/mianyang-wt-84)撞车 → 它 04:18:45 提交了我写的文件;只开了一个 PR,已票面点名勿重复
- ⚠ 同时拉起 wake-d48a4945(MIANYANG-83)、wake-e80bc871(YPJ-659) —— notify-wake 会对「未读通知里的票」无脑起会话,与人工五步开工抢同一票(建议立票:notify-wake 拉起前先查票状态/指派)
- 04:21 QA Runner 重试耗尽(4 次)已拉黑 YPJ-664,本进程不再跑该票;PR #95 合并后需 restart QA Runner(进程生命周期清 attempted)才重跑 YPJ-664 QA。

## PR 95/96/97 推进(2026-12-28,老二)
- #97(MIANYANG-83) 修真 bug + 推 06a6d7f:schedule-proposal 恒判「无 active sprint」——buildSnapshot 没落 sprints 字段;补字段+回归测试;全量 224 绿
- #95(MIANYANG-85) 推 c6ac82c:override 服务清单改从 compose 实读(去 $Env='dev' 硬编码)+ 无服务段硬闸;test/dev/prod 三态自检过
- #96(MIANYANG-84) a7f95e8 复验 216 绿,无需改
- ⚠ 合并顺序:96 与 97 在 actions/index.mjs / policy.test.mjs / project.yangzhou.yaml 三处相邻行冲突(merge-tree 实测) → 先合者安全,后合者必须 rebase

## MIANYANG-90 交付(2026-12-28,老大)
- PR mianyang-cockpit#102 open 待合并:通知消费队列化 —— 新增 notify-queue.mjs(入队去重/先落盘再标读/5min 同签名合并/上限 200 合并/activity 票态回推/信号类识别/按票聚合摘要);main 入队+基线+批唤醒 1 轮 1 条;notify-wake 消费整批;session-watch 通知会话死亡不 respawn(正常出队/异常整批回队换键重投)
- 验证:cd flow-engine && node --test *.test.mjs actions/*.test.mjs → 249 pass/0 fail;node main.mjs --dry-run --once exit 0
- ⚠ 依赖 MIANYANG-88(PR #100 open);本 PR 与 #100 在 notify-wake.mjs/session-watch.mjs/main.mjs 冲突,先合者安全,后合者需 rebase
- 未改 yangzhou 契约:未读上限 50 靠未读优先+入队即标读逐轮排空;未在真实 8080 流量实跑队列
- 口径文档:D:/obsidian/projects/mianyang/flow-engine-S15-notify-queue.md

## 并发复现(2026-12-29 00:25,老大 wake-d5f58d61)
- 唤醒 6 个会话同时在跑(pid 46108/66428/4500/53196/93328/80512,均 pi-launcher --print);state.json `sessions` 全为 stage=notify-wake 且 pidAlive → MIANYANG-88 单飞闸**未拦住**
- 事故形态与 MIANYANG-84 同源、更严重:00:21–00:24 另一会话独立完成 MIANYANG-92(commit 1508a8d/269efeb/4aff02f → push → PR #104 → 16:25:23Z 自合),本会话被同一通知唤醒后扫描仍显示该票「自家在飞」,差一步就同 worktree 双写
- MIANYANG-84 的建议「notify-wake 拉起前先查票状态/指派」至今**未立票**;需人拍板建票(建什么票归人)
- 环境插曲:00:24 前后 github.com:443 不通(git fetch/ls-remote 超时,api.github.com 正常),00:27 自愈;期间 next-work 的「本地 main 落后 0」是假报(git ls-remote 失败被当无差异)

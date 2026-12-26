# flow-engine

**现状真相(as-built)= `D:/obsidian/projects/mianyang/flow-engine-流程.md`** —— 运行拓扑 / 节点×子状态×动作表 / 失败恢复 / 运维 / 漏洞台账。设计意图见 `V2-YangZhouAI-流程引擎化-设计.md`;下面 S1–S10 是各票当时的实现口径,可能已漂移。

## S1 通用守护 `supervise.mjs`

配置在 `project.yangzhou.yaml` 的 `automation.supervise`（默认对象 = QA Runner）。
行为：读 `qa-runner.lock` 判活 → 不活则重启（滚动 1 小时最多 3 次，超限发一次 Slack 告警）；
心跳日志（子进程 stdout/stderr 追加到 `.qa-runs/qa-runner.log`）超过 30 分钟无新增，或队列非空且尾部连续 3 轮 `idle poll…` → Slack 告警（每次停滞只发一次）。
自身事件日志：`D:/data/mianyang/flow/yangzhou/supervise-qa-runner.log`（含 `restart pid=<新> was=<旧>`）。
判活（MIANYANG-50）：pid 存在 ∧ 启动时间(±5s) ∧ 命令行匹配；死 pid/复用 pid 的僵尸锁自动清。
重启闸门/告警去重状态落 `supervise-<name>.state.json`（与 logFile 同目录），守护器重启不清零。
单次 tick 抛错只记日志，连续 5 次失败 Slack 告警后退出码 1；正常重启发 `[supervise] <name> 重启`。

### 运行

```bash
cd D:/code/mianyang/flow-engine
node supervise.mjs --config project.yangzhou.yaml                 # 常驻
node supervise.mjs --config project.yangzhou.yaml --once --dry-run # 只检查，不重启、不发 Slack、不写盘
node supervise.mjs --config project.yangzhou.yaml --interval-ms 2000 --stale-min 1  # 调试覆盖
```

常用覆盖参数：`--name` `--cmd` `--cwd` `--lock-file` `--heartbeat-file` `--log-file`
`--webhook-file` `--queue-url` `--queue-token-file` `--queue-status` `--max-restarts`
`--state-file` `--max-failures` `--idle-rounds` `--once` `--dry-run`。退出码：0 正常 / 2 配置或用法错 / 1 连续失败退出。

测试（纯函数 + 配置解析）：

```bash
cd D:/code/mianyang
node --test flow-engine/supervise.test.mjs
```

### Windows 计划任务（用户登录时启动）

**静默口径（MIANYANG-69，硬规则：弹窗即 bug）**：计划任务一律走静默启动器
`script\stack-up-hidden.vbs`（`wscript //B` → powershell `-WindowStyle Hidden`），
**禁止**让计划任务直接跑 powershell/.cmd/node。计划任务口径核对命令：

```powershell
Get-ScheduledTask | Where-Object TaskName -like '*ianyang*' |
  ForEach-Object { $_.TaskName; ($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) }
```

Execute/Arguments 里应看到 `wscript.exe ... stack-up-hidden.vbs`；出现裸 `powershell` 即违例。
守卫脚本（CI/本地均可跑，违例退出 1）：

```bash
cd D:/code/mianyang/flow-engine && node script/check-silent.mjs          # 静态扫 spawn/execFile*/Start-Process
node script/check-silent.mjs --smoke                                     # 冒烟：一轮 --once 采样可见窗口
node script/catch-window.ps1 -Seconds 90                                 # 纯采样器（窗口出现即打出）
```

按设计 §8.1：命令写主仓脚本绝对路径。**由用户在合并后执行**（本仓库不自动改机器任务）：

```powershell
# 建任务（用户登录时启动）
$action = New-ScheduledTaskAction `
  -Execute "C:\nvm4w\nodejs\node.exe" `
  -Argument 'D:\code\mianyang\flow-engine\supervise.mjs --config D:\code\mianyang\flow-engine\project.yangzhou.yaml' `
  -WorkingDirectory 'D:\code\mianyang\flow-engine'
$trigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName "mianyang-supervise-yangzhou" -Action $action -Trigger $trigger `
  -Description "mianyang S1 通用守护(yangzhou QA Runner)"

# 查看 / 删除
Get-ScheduledTask -TaskName "mianyang-supervise-yangzhou" | Format-List TaskName,State
Unregister-ScheduledTask -TaskName "mianyang-supervise-yangzhou" -Confirm:$false
```

（`where node` 查本机 node 绝对路径；当前机器是 `C:\nvm4w\nodejs\node.exe`。）

### 告警

读 `D:/data/mianyang/slack-webhook.txt` 的 webhook，POST `{"text": ...}`；第一行固定
`[supervise] <对象名> <结论>`（Slack 手机推送只露第一行）。webhook 文件缺失/发送失败只记自身日志，不阻断守护。

## S2 QA 留痕统计 `stats.mjs`

QA Runner 每轮结束向 `D:/code/yangzhou-qa/.qa-runs/index.jsonl` 追加一行（字段契约见
`D:/obsidian/projects/mianyang/flow-engine-S2-record.md`）。汇总：

```bash
cd D:/code/mianyang
node flow-engine/stats.mjs                                  # 默认读 D:/code/yangzhou-qa/.qa-runs/index.jsonl
node flow-engine/stats.mjs <path/to/index.jsonl>
node --test flow-engine/stats.test.mjs
```

输出通过率/平均耗时/返工率/失败原因分布/单票历史/同 headSha flake 榜（均带样本数）。

## S3 引擎骨架 `main.mjs`

只采集 + 判态 + 打印，执行层留空（MIANYANG-24 起实现）；`--dry-run --once` 零副作用。

```bash
cd D:/code/mianyang
node flow-engine/main.mjs --dry-run --once --verbose
node flow-engine/main.mjs --dry-run --once --only YPJ-656
node --test flow-engine/*.test.mjs
```

模块：`judge.mjs`（§4 子状态纯函数）、`policy.mjs`（auto/ask/never，缺省 ask）、
`state.mjs`（幂等键/airborne/threads/signals/台账）、`pidlock.mjs`（进程身份判活，boss.lock/state 锁/守护器共用）、
`filelock.mjs`（state 读改写并发锁 `<stateFile>.lock`，boss 轮与 CLI 同协议，MIANYANG-52）、`adapters/`（tracker-yz、vcs-github、
runner-qa、agent-pi、notify-slack）。口径见 `D:/obsidian/projects/mianyang/flow-engine-S3-skeleton.md`（§5.1）。

## S4 auto 动作 `actions/`

三个 auto 动作：`create-pr`、`close-chain`（merged 后收口 6 步）、`worktree-clean`；每步先写
`airborne` intent 再执行，成功移入 `state.json` actions + 追加台账 `actions.jsonl`（含 revert 命令）。
`merge-pr` 仍为 `never`；`ask` 卡片与回执见 S5。

```bash
cd D:/code/mianyang
node flow-engine/main.mjs --dry-run --once --verbose   # 只列动作与幂等键,不写 state/台账/文件
node --test flow-engine/*.test.mjs
```

口径见 `D:/obsidian/projects/mianyang/flow-engine-S4-actions.md`。

## S5 Slack 卡片 / ask 回执 `ask-cards.mjs` + `notify-slack.mjs`

- `ask-cards.mjs`：决策卡格式（`[#id] ask/never ...` + 影响 + 回退 + 回执格式）与回执解析（只认 thread 内 `#id 同意/跳过` 或 ✅/❌ reaction）；缺 revert 自动升 `never`。
- `notify-slack.mjs`：bot API `chat.postMessage` 一票一 thread；四类分投 `action/flow/alert/stats`；缺 bot token 降级 webhook 单向发字（token 永不落日志/状态）。
- `notify-toast.mjs`（MIANYANG-16）：票转 Manual Test 与 Slack **并发**弹本机 Windows toast（`notify.toast.enabled` 缺省开，仅 windows）；脚本纯 ASCII，中文走 `TOAST_TITLE`/`TOAST_BODY` 环境变量；一边成功即算发出，两路全挂才 `state.failed` 重试。
- `ask` 生命周期：状态写入 `state.json` 的 `asks`；超时 `limits.askTimeoutHours`（缺省 4）提醒一次、不自动执行；提醒后再过 `limits.askEscalateHours`（缺省 4）仍无回执 → **升级一条**（带已阻塞时长，MIANYANG-53）；同意后执行（当前 `fallback-done`）并记台账 `tier:"ask"` + revert。

```bash
cd D:/code/mianyang
node flow-engine/main.mjs --dry-run --once --verbose   # 卡片 planned,不发 Slack/不写 state
node --test flow-engine/*.test.mjs
```

配置：`notify.tokenFile`（默认 `D:/data/mianyang/slack-app-tokens.json`，键 `botToken`）、`channelActions/channelOps/channelStats`（须填真实 channel ID，现 yaml 里 `C_ACT/C_OPS/C_STATS` 是占位）、`webhookFile`。口径见 `D:/obsidian/projects/mianyang/flow-engine-S5-slack-cards.md`。

## S6 审批信号通道 `signals.mjs`

- 票面 comment 精确格式：`spec 通过` / `spec 打回:<意见>` / `通过`(手测)；Slack 票 thread 回复同 spec 两式 + ✅/❌ reaction（跳过 `[#id] ask/never` 决策卡）。
- 幂等按 commentId / slack message ts(+reaction) 记入 `state.signals[ticket].seen*`；通过置 `spec:<票>:v<n>` done 并写 `next=wake-dev(impl)`，打回轮次 +1 写 `next=wake-dev(revise-spec)`；手测通过按 activity「进入 In Progress 前最后一次 assigned/reassigned」回派原开发者并交 `create-pr`。
- `wake-dev` 进程本体属 MIANYANG-27；`consumeSignals` 在 `runOnce` 中先于动作执行，`--dry-run` 只列 planned 不改状态。

口径见 `D:/obsidian/projects/mianyang/flow-engine-S6-signals.md`。


## S7 developer 会话化 `wake-dev` / `mt-<票>`

- `actions/wake-dev.mjs`：消费 `state.signals[ticket].next`（`impl` / `revise-spec`）与 judge 的 `wake-dev` findings（`qa-rework`→rework、`ci-red`→fix-ci、`conflict`→fix-conflict），以及 `In Progress` 且 worktree 已备但分支无 spec/实现的 `spec-draft`；命令 `pi --print --session-id dev-<票> "<阶段指令>"`，cwd=该票 worktree；每阶段 prompt 钉死边界（§5.3），幂等键 spec 轮次用 `wake-dev:<票>:<stage>:v<n>`（不复用 `spec:<票>:v<n>`）。
- `actions/wake-mt.mjs`：`mt-prep-request`（ask 审批后）拉 `mt-<票>` 做手测准备（起 server/造数据带票号/手测卡）；Manual Test「通过」追加 `mt-clean` auto 动作拉同 session 清理。
- 并发隔离：session 粒度=票、boss 无当前票、finding/next 全带 ticket；找不到 worktree 则 `skipped:no-worktree`（不猜路径、保留 next 重试）。

```bash
cd D:/code/mianyang
node flow-engine/main.mjs --dry-run --once --verbose   # 只列 planned,不 spawn/不写 state
node --test flow-engine/*.test.mjs
```

口径见 `D:/obsidian/projects/mianyang/flow-engine-S7-dev-session.md`。

## S8 boss CLI(人—boss 一次性命令面)`cli.mjs` + `dispatch`

boss 本身无对话框;人通过 `boss <verb>` 一次性命令触发机械动作(讨论留在交互式 pi 会话)。
机器本地 shim `C:\Users\Administrator\bin\boss.cmd` → `node D:/code/mianyang/flow-engine/cli.mjs %*`(shim 不入库)。

```bash
cd D:/code/mianyang/flow-engine
node cli.mjs status                                     # 只读:非 Done 票 + 子状态
node cli.mjs dispatch [--dry-run] [--only 票] [--assign 名]   # 挑票→分支→worktree→指派→In Progress,随后跑一轮
node cli.mjs asks                                       # 列卡片(#id)
node cli.mjs ok 1 / skip 1                              # 批准/跳过卡片(ok 立即执行)
node cli.mjs comment YPJ-656 "spec 通过"                # 票面评论 = 信号入口
node cli.mjs run [--dry-run]                            # 跑一轮完整循环
node --test flow-engine/*.test.mjs
```

`dispatch` 挑票真值表(§2):`To Do` + 未 `blocked` + `blockedBy` 空 + 无分支/无 worktree + WIP 余量
(`agent.maxSessions`);排序 `boardOrder` 升序(null 沉底,与前端一致),同序按票号。执行五步固定:
`tracker.createBranch`(`yz items branch`,票面 gitRefs 不断链)→ `vcs.fetchBranch` → `vcs.worktreeAdd`
→ 可选 `assign` → `setStatusByName(In Progress)`;幂等键 `dispatch:<票>`。**只能由 CLI 触发**,不进
`policy.auto`(否则每轮自动挑票)。口径见 `D:/obsidian/projects/mianyang/flow-engine-S8-boss-cli.md`。

## S9 只看板 + 终端摘要 + 周期日志(`cycle.jsonl`)

- **看板过滤**:`buildSnapshot` 只剔 `To Do` 的 backlog 票;「在看板」= `onBoard === true || sprintId ∈ active level-1 组`(与前端 YPJ-285 同口径)。实测:32 张非 Done → 7 张(看板)/ 25 张(backlog 隐)。
- **终端摘要**:缺省每轮只出 `[cycle] 票 N(看板 B / backlog X 已隐) findings M(auto/ask/never)` + 动作/卡片行 + 四行汇总;每票明细与「未声明动作」逐条要 `--verbose`。
- **周期日志**:每轮追加一行 JSONL 到 `<stateFile 同目录>/cycle.jsonl`(`D:/data/mianyang/flow/yangzhou/cycle.jsonl`),字段 `ts/project/phase/ms/tickets/board/backlog/findings{total,bySubstate}/executed/planned/cards/receipts/signals/woken/warnings`;`--log-detail full` 追加 `findingsDetail[]`。dry-run 不落盘。
- **失败轮次留痕(MIANYANG-51)**:本轮抛错时写 `{ts, project, phase:"error", ms, error}`(≤300 字摘要)后照旧上抛;`phase:"done"` 才代表轮次成功。不写 `begin` 行(会让卡死看起来新鲜)。

```bash
cd D:/code/mianyang
node flow-engine/main.mjs --dry-run --once            # 摘要模式(≤8 行)
node flow-engine/main.mjs --dry-run --once --verbose  # 逐票明细
node flow-engine/main.mjs --once --log-detail full    # cycle.jsonl 带 findings 明细
```

口径见 `D:/obsidian/projects/mianyang/flow-engine-S9-board-and-cycle-log.md`(驾驶舱摄取 = MIANYANG-35)。

## S10 失败与恢复(`state.failed` / `boss reset` / boss 自愈)

- **失败态**:动作抛错 → `runStep` 清 `airborne` 并写 `state.failed[key] = {at, error, attempts, ticket, action, intent}`;成功重试自动删除该条。`boss status` 末段列出所有失败键。
- **重试**:`boss reset <key>` 清 `airborne`+`failed` 后**原命令重跑**即可 —— 分支已建(409)与 worktree 已存在都按幂等放行;`dispatch --only <票>` 显式指定时跳过「无分支/无 worktree」过滤,半成品票可重派(自动挑票口径不变)。
- **会话起不来**:`agent-pi` 等 `spawn`/`error` 事件,pid 为空即抛错;`wake-dev` 发 Slack 告警并落 `failed`,**不再记 done**。
- **boss 常驻自愈**:`main.mjs` 长循环写 `automation.boss.lockFile`(`{"pid":N,"startedAt":...,"script":...}`,`--once` 不写);`node supervise.mjs --name boss` 读 `automation.boss`,心跳 = `cycle.jsonl` **最近一条 `phase≠error` 行的 ts**(MIANYANG-51;纯文本心跳仍按 mtime),进程死则按上限重启,停滞告警附「尾部连续失败轮次 + 最近错误」;闸门状态落 `supervise-boss.state.json`。

```bash
cd D:/code/mianyang/flow-engine
node cli.mjs status                 # 含「失败 N:key=... 次数=...」
node cli.mjs reset dispatch:YPJ-657 # 清失败/airborne → 原命令重跑
node supervise.mjs --name boss      # boss 常驻监护(心跳=cycle.jsonl)
```

口径见 `D:/obsidian/projects/mianyang/flow-engine-S8-boss-cli.md` §5。

## S11 空转/降级告警(`alert` 动作 + `trackActivity`)

- **一条动作** `alert`(`actions/alert.mjs`,已进 `policy.auto`):经 `runStep` 幂等,`notifier.send({category:"alert"})` 发到 ops 频道;文案 `[alert] <substate>` / `<detail>` / `key: <幂等键>`。
- **活动信号**(`state.mjs trackActivity`,落 `state.seenStatus/seenPrs/streaks/alertedFailed`):票状态迁移、PR `headSha`/`state` 变化、成功动作(`alert:` 前缀除外)都算「在动」;`idleMs` 超 `limits.idleAlertHours`(缺省 6) → `pipeline-idle`。
- **降级**:`warnings` 非空(采集适配器调用失败,含 `tracker.listTickets`) → `degraded`,按小时桶合并复报,正文带「连续 N 轮 + since + 哪类调用」。
- **0 票**:连续 `limits.zeroTicketRounds`(缺省 3)轮 0 票 → `zero-tickets`。
- **失败/恢复**:`state.failed` 非空 → `action-failed`(每小时桶复报);恢复后一条 `action-recovered`(只一次)。

```bash
cd D:/code/mianyang
node flow-engine/main.mjs --once --log-detail full   # 一轮;告警落台账与 cycle.jsonl
```
口径见 `D:/obsidian/projects/mianyang/flow-engine-S11-idle-alerts.md`。

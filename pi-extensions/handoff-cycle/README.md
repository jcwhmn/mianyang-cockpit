# pi-handoff-cycle

一个命令完成换届:写 handoff → 开新会话 → 在新会话里接续。

```
/handoff-cycle 修 YPJ-58 的 QA 反馈
```

可选 `--model=<login>`:换届后先切到指定 login 的模型再发接续消息(恢复那一轮就跑在新模型上):

```
/handoff-cycle --model=qianfan 修 YPJ-58 的 QA 反馈
```

- `zai` = glm-5.3-flash(默认,不传 flag 就不切,落回 pi 默认)
- `agent-plan` = deepseek-v4.1-flash
- `qianfan` = deepseek-v4.1-flash

login 未配置登录时 setModel 返回 false,提示后继续用默认模型,换届不中断。

## 它做什么

1. 在当前会话里跑 `/skill:handoff <焦点>`,让 handoff 技能把交接文档写到
   `.scratch/handoff/CURRENT.md`
2. 确认文件真的更新了(mtime 变了),否则中止并报错——不做"没有文档就换届"
3. `ctx.newSession()`,把旧会话作为 `parentSession` 记录
4. 在新会话里发一句:`接续 .scratch/handoff/CURRENT.md 的工作…本届重点:<焦点>`

## 设计取舍

- **事件同步而非 await**:`pi.sendUserMessage` 是 fire-and-forget(bindCore 层丢弃了
  promise),`ctx.waitForIdle()` 在运行尚未启动时也会立即返回。所以用
  `agent_start`/`agent_end` 事件包住整轮：发送后等 `agent_end`,另加 15s 护栏，
  运行没启动（skill 未展开、模型不可用）时报错而不是静默卡住。
- **失败要响亮**:handoff 没写出来(技能没跑、你按了 Esc)时**不换届**,因为这个动作会丢掉未记录的上下文。
- **运行中拒绝**:`ctx.isIdle()` 为假时直接提示,避免把任务切成两半。
- **切模型走 session_start**:`withSession` 拿到的 `pi` 属于旧会话,换届后已是 stale(调用即抛);
  `ReplacedSessionContext` 没有 `setModel`。所以 `--model` 的模型先记在模块变量里,
  由新会话的 `session_start`(早于 `withSession`)用新会话的 `pi` 落地。
- **与自动接续扩展共存**:换届前把当前 handoff 的 mtime 写进 `.scratch/handoff/.resumed`,
  任何"启动时读 handoff"的扩展因此静默,新会话只会收到本命令这一条接续消息。

## check.sh — 三场景共用的 gate(零 token)

`check.sh [项目KEY] [仓库目录]`:gh / yz / git 判定,不跑 LLM。

- **WIP** = 项目里 `In Progress` 票数,上限 `WIP_LIMIT`(默认 2);CI 红、未推送等即时辅助活**不占 WIP**。
- 辅助活清单(优先级):`ci-red`(修 CI)→ `unpushed`(推送)→ `dirty`(只提醒,可能属于别的会话)→ `pr-open`(只列出)。
- 输出逐行机器可读,最后一行 `VERDICT`:
  - 场景 2(定时器):只有 `DO` 行才值一轮 LLM,`REMIND`/`INFO` 不派活;
  - 场景 3(收尾自查):`DO` 自己做,`PULL` 从 To Do 捞一张,`IDLE` 收尾;
  - 场景 1(外部唤醒):唤醒后先跑它决定做什么。

## 安装

```bash
pi install D:/code/mianyang/pi-extensions/handoff-cycle
```

依赖:handoff 技能存在(命令 `skill:handoff`)。技能缺失时命令会报"handoff 未生成"并中止。

## 已知边界

- handoff 的默认路径是 `.scratch/handoff/CURRENT.md`(技能约定);技能里另指定路径则本命令看不到更新。
- 只在交互模式有意义(命令只能在 TUI 里输入)。
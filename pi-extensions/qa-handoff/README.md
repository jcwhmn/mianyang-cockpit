# pi-qa-handoff（存档，未安装）

> 2026-12-16 存档：从 `~/.pi/agent/packages/qa-handoff` 移入，已 `pi uninstall`（用户拍板：QA 不需要智能，按固定规则做成普通应用）。需要时再启，见下。

双会话接力：开发会话移票到 QA 后发信号即停；QA 会话（`pi --name QA`）**只在空闲时**被文件信号唤醒，忙不打断；信号由扩展在 settle 后自动清空（新信号到达则不丢）。含两个扩展：

- `extensions/qa-wake.ts` —— 中继：信号文件 watch + `qa_request` 工具 + `/qa-request` 命令；QA 名字经 `/new`/`/fork` 继承
- `extensions/handoff-resume.ts` —— `/new` 或新启的会话若 cwd 有 12h 内未消费的 `.scratch/handoff/CURRENT.md`，自动注入一条「接续 handoff」（`.resumed` 标记防重复接管）

## 启用

```bash
pi install D:/code/mianyang/pi-extensions/qa-handoff   # 装回
# 或单文件快速试：cp 到 ~/.pi/agent/extensions/ 后 /reload
```

## 拆除

```bash
pi uninstall D:/code/mianyang/pi-extensions/qa-handoff
```

注意：包内扩展会读写 `E:/handoff/qa.wake` 与 `.scratch/handoff/.resumed`，拆除后这两个残留可删可留。

## What it does

**`extensions/qa-wake.ts`** - the relay.

- A session named `QA` (override: `QA_SESSION_NAME`) watches a signal file
  (default `E:/handoff/qa.wake`, override: `QA_WAKE_FILE`). Other sessions never
  wake themselves.
- Non-empty signal = "check the queue". Written by the `qa_request` tool, the
  `/qa-request` command, or any shell: `echo "YPJ-58" > E:/handoff/qa.wake`.
- Empty signal = already looked at. The QA session does not clear it by hand:
  the wake run empties the file once it settles, unless a newer signal arrived.
- One wake per new signal version, only while idle. A busy QA session is never
  interrupted; it picks the signal up at its next idle transition.
- A session started with `/new` or `/fork` from a QA session inherits the name,
  so clearing the context keeps the role.
- A signal written while Pi was down is picked up 20s after the next start.

Because the wake message is a plain user message, the QA session runs its own
queue-check routine; the extension carries no instructions of its own.

## `extensions/handoff-resume.ts` - resume after `/new`

If `.scratch/handoff/CURRENT.md` exists in the session cwd, was written in the
last `HANDOFF_MAX_AGE_H` hours (default 12), and was not already resumed, a
fresh TUI session (`/new` or launch) gets one message: continue that handoff. A
`.scratch/handoff/.resumed` marker records the resumed version, so a later
launch does not take over the session again.

## Setup

```bash
pi install <absolute path to this directory>
```

Then, for the QA side: `pi --name QA`. For the dev side, nothing.

## Dev discipline

After moving a ticket to the QA status, call the `qa_request` tool (or type
`/qa-request YPJ-58`), then stop. Do not wait for QA.

## Platform facts

- A directory `fs.watch` aborts the process on Windows/Node 26 (libuv
  `fs-event.c` assertion), so the watcher targets the file itself.
- That is also why clearing empties the file instead of deleting it.
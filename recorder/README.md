# mianyang-recorder（已废弃，2026-12-25 / MIANYANG-20）

> **废弃**：cockpit 数据源已改为 pi session JSONL(`~/.pi/agent/sessions/`)；本扩展不再安装/消费，旧 md 历史数据保留不删。本目录仅留档。若仍需 provider 原始 payload(wire)，另做默认关闭的开关，不与主数据源混。

pi extension。把 pi 与 model 之间的**每一条**输入/输出各写成一个独立 md，**平铺**在项目目录下（没有会话子目录）。

契约（目录、文件名、frontmatter）见 `D:/obsidian/projects/mianyang/PRD-记录与监控.md` §1。

## 两层 + 关联

| tier | 内容 | role |
|---|---|---|
| `overview` | 用户提交的 prompt；agent 的**纯文本**回复 | `in` / `out` |
| `detail` | thinking、工具调用参数、每个工具结果 | `out` / `tool` |
| `detail` | system prompt（AGENTS.md / skills / 工具声明），**内容变了才写** | `sys` |
| `detail` | provider 原始请求 payload（真正发出去的 JSON） | `wire` |

- `parent`：上一条记录的 key → 整条会话是一串链。
- `turn`：这一轮是从哪条 `in` 开始的（同一轮的所有 detail 记录都指向同一条 `in`）。
- `ts` + `seq4` + `sess8` 在文件名里：时间关联、会话归属都能靠文件名做，不用读正文。

## 装 / 卸

```sh
cd D:/code/mianyang
pi install ./recorder       # 写进 ~/.pi/agent/settings.json 的 packages
pi remove ./recorder
```

装完后**新开的** pi 会话才加载。改本目录源码后重开会话或 `/reload` 即生效，不用重装。

## 配置

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `MIANYANG_RECORD_DIR` | `D:/data/mianyang` | 记录根目录（D 盘 SSD，不在 vault 里）；每项目一个子目录 |
| `MIANYANG_RECORD_DETAIL` | `full` | `full`=两层全记；`text`=只留 overview（无 thinking/工具结果/sys/wire） |
| `MIANYANG_RECORD_WIRE` | `1` | `1`=记 provider 原始 payload；`0`=不记（每份约 30–60KB） |

## 产物

```
D:/data/mianyang/yangzhou/
  20261207194605-0000-9e8295a3-in.md     overview
  20261207194605-0001-9e8295a3-sys.md    detail   system prompt（变了才写）
  20261207194605-0002-9e8295a3-wire.md   detail   provider payload
  20261207194605-0003-9e8295a3-out.md    detail   tool calls 参数
  20261207194608-0004-9e8295a3-tool.md   detail   工具结果
  20261207194608-0005-9e8295a3-out.md   overview 最终回答
```

- `sys` / `wire` 是**旁挂**的（不更新 `lastKey`），不进对话链；靠 `turn` 与 `ts` 和对应的一轮关联。
- `sys` 按 prompt 内容 sha1 去重：同一份 system prompt 一个会话只存一次，变了才追加。
- `wire` 按 payload 内容 sha1 去重（重试/续传的同一份不重复写），单份最大 512KB。

- frontmatter 全部机器事实，值一律 `JSON.stringify`（避开 YAML 的 `: #` 歧义）；正文裸 markdown，frontmatter 后空一行再开始。
- `thinking` 与 `tool calls` 各成一段，包在随内容变长的围栏里（agent 输出里的 ``` 打不坏结构）。
- 单条正文 >64KB 截断，`chars` 记全长并标 `truncated: true`（工具输出是体积大头）。

## 开销（要知道）

细节全开时**每个工具结果、每次请求都是一个文件**。工具结果几十到上百个、`wire` 每轮 30–60KB，**1~5MB/天**是常态。想省：

- 不要 payload：`MIANYANG_RECORD_WIRE=0`
- 只要总账：`MIANYANG_RECORD_DETAIL=text`

## 已知局限

- 只有 `local` sink，没有 S3(rustfs) 写入，也没有 spool/pusher。
- 不记 skills / extensions 用量（`pi.getAllTools()` 是否带注册来源未核实）。
- `source` 恒为 `zed/tui`；obsidian / slack / rpc 入口的标注还没接。
- 会话中途 `cwd` 变了，记录会分到两个项目目录；resume 后 `seq` 从 0 重来（靠 `ts` 区分）。
- 写失败只 `console.warn`，没有重试队列。
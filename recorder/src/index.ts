// mianyang-recorder v0.4 —— pi 与 model 之间的每条输入/输出各落一个 md,平铺在项目目录下
// 契约:D:/obsidian/projects/mianyang/PRD-记录与监控.md §1
// 两层:tier=overview(用户输入 + agent 文本回复)| tier=detail(thinking / tool calls / tool 结果 / system prompt / provider payload)
// 关联:parent(上一条) + turn(这一轮是从哪条 in 开始的) + ts(时间)
// 开关:MIANYANG_RECORD_DETAIL=full(默认) | text(只留 overview)
//      MIANYANG_RECORD_WIRE=1(默认,记 provider 原始 payload) | 0(不记)
import { mkdirSync, writeFileSync, renameSync } from "fs"
import { join, basename } from "path"
import { createHash } from "crypto"

const ROOT = (process.env.MIANYANG_RECORD_DIR || "D:/data/mianyang").replace(/\\/g, "/").replace(/\/+$/, "")
const DETAIL = (process.env.MIANYANG_RECORD_DETAIL || "full").toLowerCase()
const WIRE = (process.env.MIANYANG_RECORD_WIRE || "1").toLowerCase() !== "0"
const MAX_BODY = 64 * 1024 // 单条正文上限,超出截断并在 frontmatter 标注
const MAX_WIRE = 512 * 1024 // provider payload 体积大头,单文件最多 512KB

const pad = (n: number, width = 2) => String(n).padStart(width, "0")

// UTC 秒级:本地时区会让多机器/DST 下的 key 顺序变乱
function stamp(ms: number): string {
  const d = new Date(ms)
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  )
}

function projectKey(cwd: string): string {
  const name = basename(String(cwd || "unknown").replace(/\\/g, "/")) || "unknown"
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || "unknown"
}

// 值一律走 JSON:避开 YAML 的 : # 歧义,字符串/数组/对象都稳
function fm(key: string, value: unknown): string {
  return `${key}: ${typeof value === "number" ? value : JSON.stringify(value)}`
}

// 围栏长度跟着内容走:agent 输出里的 ``` 不会把文件结构打坏
function fence(content: string, lang = "text"): string {
  const longest = (content.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
  const mark = "`".repeat(Math.max(4, longest + 1))
  return `${mark}${lang}\n${content.replace(/\s*$/, "")}\n${mark}`
}

function blocks(msg: any, type: string): any[] {
  return Array.isArray(msg?.content) ? msg.content.filter((b: any) => b?.type === type) : []
}

function textOf(msg: any, type = "text"): string {
  return blocks(msg, type).map((b: any) => (typeof b.text === "string" ? b.text : "")).join("\n\n")
}

export default function (pi: any): void {
  let sessionId = ""
  let sessionTag = "00000000"
  let cwd = ""
  let seq = 0
  let lastKey = ""
  let turn = ""
  let sysHash = ""
  let wireHash = ""

  const safe = (fn: () => void) => {
    try {
      fn()
    } catch (err) {
      // 记录失败绝不能打断 agent 回合
      console.warn("[mianyang] record failed:", err instanceof Error ? err.message : err)
    }
  }

  function record(role: "in" | "out" | "tool" | "sys" | "wire", tier: "overview" | "detail", ms: number, fields: Record<string, unknown>, body: string, cap = MAX_BODY, chain = true): string {
    const dir = join(ROOT, projectKey(cwd))
    // 平铺在项目目录下:sess8 保证两个会话在同一秒也不撞,seq4 保证会话内顺序
    const key = `${stamp(ms)}-${pad(seq++, 4)}-${sessionTag}-${role}`
    const raw = String(body ?? "")
    const truncated = raw.length > cap
    const text = truncated ? `${raw.slice(0, cap)}\n\n[truncated ${raw.length - cap} chars]` : raw
    const head = [
      "---",
      fm("schema", "mianyang.record/v3"),
      fm("session_id", sessionId),
      fm("project", projectKey(cwd)),
      fm("cwd", cwd.replace(/\\/g, "/")),
      fm("ts", new Date(ms).toISOString().replace(/\.\d+Z$/, "Z")),
      fm("seq", seq - 1),
      fm("role", role),
      fm("tier", tier),
      fm("parent", lastKey || null),
      ...(turn ? [fm("turn", turn)] : []),
      ...Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => fm(k, v)),
      fm("chars", raw.length),
      ...(truncated ? [fm("truncated", true)] : []),
      "---",
      "",
      "",
    ].join("\n")
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `.${key}.tmp`)
    writeFileSync(tmp, `${head}${text.replace(/\s*$/, "")}\n`, "utf8")
    renameSync(tmp, join(dir, `${key}.md`))
    // sys / wire 是旁挂的记录,不进对话链
    if (chain) lastKey = key
    return key
  }

  pi.on("session_start", () => {
    sessionId = ""
    sessionTag = "00000000"
    seq = 0
    lastKey = ""
    turn = ""
    sysHash = ""
    wireHash = ""
  })

  // —— overview 层:用户实际提交给 model 的那段 prompt(已展开 skill / template)——
  pi.on("before_agent_start", (event: any, ctx: any) => {
    safe(() => {
      if (event?.messageType !== "user" || typeof event.prompt !== "string") return
      sessionId = String(ctx?.sessionManager?.getSessionId?.() ?? "")
      sessionTag = createHash("sha1").update(sessionId || "nosession").digest("hex").slice(0, 8)
      cwd = String(ctx?.sessionManager?.getCwd?.() ?? ctx?.cwd ?? "")
      turn = record("in", "overview", Date.now(), {
        source: "zed/tui",
        images: Array.isArray(event.images) ? event.images.length : 0,
      }, event.prompt)

      // system prompt(AGENTS.md / skills 清单 / 工具声明):内容变了才存一份,不变不重复
      if (DETAIL !== "text") {
        const prompt = String((typeof ctx?.getSystemPrompt === "function" ? ctx.getSystemPrompt() : "") ?? event.systemPrompt ?? "")
        const hash = createHash("sha1").update(prompt).digest("hex").slice(0, 12)
        if (prompt && hash !== sysHash) {
          sysHash = hash
          record("sys", "detail", Date.now(), { hash }, prompt, MAX_BODY, false)
        }
      }
    })
  })

  // —— detail 层:model 的每条回复(thinking / 工具调用参数)与每个工具结果 ——
  pi.on("message_end", (event: any, ctx: any) => {
    safe(() => {
      const msg = event?.message
      if (!msg) return
      sessionId = String(ctx?.sessionManager?.getSessionId?.() ?? sessionId)
      cwd = String(ctx?.sessionManager?.getCwd?.() ?? cwd)
      const ms = Number(msg.timestamp) || Date.now()

      if (msg.role === "toolResult") {
        if (DETAIL === "text") return
        const body = textOf(msg) || blocks(msg, "image").map(() => "(image)").join("\n")
        record("tool", "detail", ms, {
          tool_name: msg.toolName,
          tool_call_id: msg.toolCallId,
          is_error: msg.isError === true,
        }, body)
        return
      }

      if (msg.role !== "assistant") return
      const text = textOf(msg)
      const thinking = DETAIL === "text" ? "" : textOf(msg, "thinking")
      const calls = DETAIL === "text" ? [] : blocks(msg, "toolCall").map((c: any) => `${c.name} ${JSON.stringify(c.arguments ?? {})}`)
      if (!text.trim() && !thinking.trim() && !calls.length) return

      const usage = msg.usage ?? {}
      const parts = [text]
      if (thinking.trim()) parts.push(`### thinking\n\n${fence(thinking)}`)
      if (calls.length) parts.push(`### tool calls\n\n${fence(calls.join("\n"))}`)
      const detail = Boolean(thinking.trim() || calls.length)
      record("out", detail ? "detail" : "overview", ms, {
        provider: msg.provider,
        model: msg.model,
        stop_reason: msg.stopReason,
        tokens: {
          input: usage.input ?? 0,
          output: usage.output ?? 0,
          cache_read: usage.cacheRead ?? 0,
          cache_write: usage.cacheWrite ?? 0,
        },
        cost: typeof usage?.cost?.total === "number" ? usage.cost.total : undefined,
        thinking_level: msg.thinkingLevel,
        tool_calls: calls.length,
      }, parts.filter(Boolean).join("\n\n"))
    })
  })

  // —— provider 原始请求 payload(真正发出去的 JSON) ——
  pi.on("before_provider_request", (event: any, ctx: any) => {
    safe(() => {
      if (DETAIL === "text" || !WIRE) return
      const payload = event?.payload
      if (!payload) return
      const json = JSON.stringify(payload, null, 2)
      const hash = createHash("sha1").update(json).digest("hex").slice(0, 12)
      if (hash === wireHash) return // 重试 / 续传的同一份 payload 不重复写
      wireHash = hash
      if (!sessionId) {
        sessionId = String(ctx?.sessionManager?.getSessionId?.() ?? "")
        sessionTag = createHash("sha1").update(sessionId || "nosession").digest("hex").slice(0, 8)
      }
      if (!cwd) cwd = String(ctx?.sessionManager?.getCwd?.() ?? "")
      record("wire", "detail", Date.now(), {
        hash,
        model: payload.model,
        tools: Array.isArray(payload.tools) ? payload.tools.length : undefined,
      }, fence(json, "json"), MAX_WIRE, false)
    })
  })
}
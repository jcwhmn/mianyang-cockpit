// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):agent-pi 适配器(骨架:构造命令 + 可注入 spawn)。
import { spawn } from "node:child_process";
import { processStartedAt } from "../pidlock.mjs";

export function buildAgentCommand(cfg, { sessionId, prompt, cwd } = {}) {
  const args = ["--print", "--session-id", sessionId, prompt ?? ""];
  // Windows:`pi` 是 .cmd shim,spawn 直调 EINVAL(Node 20+ 禁直调 .cmd);走 launcher 的 js 入口,
  // 参数不经 cmd.exe 解析(prompt 含空格/引号也安全)。
  if (cfg.agent?.launcher) return { bin: process.execPath, args: [cfg.agent.launcher, ...args], cwd: cwd ?? null };
  return { bin: cfg.agent?.bin ?? "pi", args, cwd: cwd ?? null };
}

/** MIANYANG-37:等 Node 的 spawn/error 事件 —— EINVAL 这类失败不返回 pid(null)。 */
function awaitPid(child) {
  if (typeof child?.once !== "function") return Promise.resolve(child?.pid ?? null);
  return new Promise((resolve, reject) => {
    child.once("spawn", () => resolve(child.pid ?? null));
    child.once("error", reject);
  });
}

export function createAgent(cfg, deps = {}) {
  const spawnImpl = deps.spawn ?? spawn;
  return {
    kind: "pi",
    buildCommand(opts) {
      return buildAgentCommand(cfg, opts);
    },
    async spawnSession(opts) {
      const cmd = buildAgentCommand(cfg, opts);
      // MIANYANG-40:会话必须活过 boss 常驻进程 —— 不 detach 的话重启常驻会把正在干活的 agent 一起带走。
      const child = spawnImpl(cmd.bin, cmd.args, {
        cwd: cmd.cwd ?? undefined,
        stdio: "ignore",
        detached: true,
        windowsHide: true,
      });
      const pid = await awaitPid(child);
      // 台账 startedAt 必须是进程实际创建时间:引擎「本轮 now」比 spawn 早几十秒(spawn 在轮末),
      // 拿 now 记会让 session-watch 的 ±5s 身份校验每轮把活会话判死 → 通知批无限回队重起(MIANYANG-93)。
      const startedAtMs = processStartedAt(pid);
      child.unref?.();
      return { pid, command: cmd, startedAtMs };
    },
  };
}

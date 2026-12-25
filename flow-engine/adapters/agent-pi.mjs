// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):agent-pi 适配器(骨架:构造命令 + 可注入 spawn)。
import { spawn } from "node:child_process";

export function buildAgentCommand(cfg, { sessionId, prompt, cwd } = {}) {
  const args = ["--print", "--session-id", sessionId, prompt ?? ""];
  // Windows:`pi` 是 .cmd shim,spawn 直调 EINVAL(Node 20+ 禁直调 .cmd);走 launcher 的 js 入口,
  // 参数不经 cmd.exe 解析(prompt 含空格/引号也安全)。
  if (cfg.agent?.launcher) return { bin: process.execPath, args: [cfg.agent.launcher, ...args], cwd: cwd ?? null };
  return { bin: cfg.agent?.bin ?? "pi", args, cwd: cwd ?? null };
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
      const child = spawnImpl(cmd.bin, cmd.args, { cwd: cmd.cwd ?? undefined, stdio: "ignore" });
      return { pid: child?.pid ?? null, command: cmd };
    },
  };
}

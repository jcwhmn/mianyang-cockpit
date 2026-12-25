// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):agent-pi 适配器(骨架:构造命令 + 可注入 spawn)。
import { spawn } from "node:child_process";

export function buildAgentCommand(cfg, { sessionId, prompt, cwd } = {}) {
  const bin = cfg.agent?.bin ?? "pi";
  return { bin, args: ["--print", "--session-id", sessionId, prompt ?? ""], cwd: cwd ?? null };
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

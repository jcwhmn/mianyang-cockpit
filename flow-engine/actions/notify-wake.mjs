// MIANYANG-77:notify-wake —— 未读通知唤醒(原 wake-watcher 唯一独有能力并入):冷启 agent 会话灌唤醒语。
import { runStep } from "./step.mjs";
import { recordSession } from "./session-watch.mjs";

export async function notifyWake(ctx) {
  const f = ctx.finding ?? {};
  // 每条通知一条会话(wake-dev 的 dev-<票> 同款):复用固定 id 时第二条会撞上还活着的第一条
  const id = String(f.key ?? "").replace(/^notify-wake:/, "") || "no-id";
  const prefix = ctx.cfg?.agent?.wakeSessionPrefix ?? "wake-";
  const sessionId = `${prefix}${id.slice(0, 8)}`;
  return runStep(ctx, {
    key: f.key ?? `notify-wake:${id}`,
    intent: `冷启唤醒会话:${String(f.detail ?? "").slice(0, 80)}`,
    ticket: f.ticket ?? null,
    action: "notify-wake",
    tier: ctx.tier ?? "auto",
    run: async () => {
      const agent = ctx.adapters?.agent;
      if (!agent?.spawnSession) throw new Error("notify-wake: 缺 agent 适配器");
      const cwd = ctx.cfg?.vcs?.repoRoot ?? "D:/code/yangzhou";
      const prompt = `[唤醒] 有未读通知:${f.detail ?? ""}。跑 node D:/code/mianyang/tools/next-work.mjs 取活扫描,按结果自动收尾或取票开工;无活则继续待命。`;
      const r = await agent.spawnSession({ sessionId, prompt, cwd });
      const pid = r?.pid;
      if (!pid) throw new Error(`${sessionId} spawn 未返回 pid`); // 「没起来」不许记 done(MIANYANG-37)
      // 进 session-watch 台账,与 wake-dev 同等受判活/重派/并发上限约束
      recordSession(ctx.state, { sessionId, pid, ticket: f.ticket ?? null, stage: "notify-wake", cwd, action: "notify-wake" });
      return {
        result: `spawned ${sessionId} pid=${pid}:${String(f.detail ?? "").slice(0, 80)}`,
        revert: `结束 ${sessionId} 会话(pid=${pid})`,
      };
    },
  });
}
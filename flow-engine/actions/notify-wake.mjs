// MIANYANG-77:notify-wake —— 未读通知唤醒(原 wake-watcher 唯一独有能力并入):冷启 agent 会话灌唤醒语。
import { runStep } from "./step.mjs";

export async function notifyWake(ctx) {
  const f = ctx.finding ?? {};
  return runStep(ctx, {
    key: f.key ?? "notify-wake:nosha",
    intent: `冷启唤醒会话:${String(f.detail ?? "").slice(0, 80)}`,
    ticket: f.ticket ?? null,
    action: "notify-wake",
    tier: ctx.tier ?? "auto",
    run: async () => {
      const agent = ctx.adapters?.agent;
      if (!agent?.spawnSession) throw new Error("notify-wake: 缺 agent 适配器");
      const cwd = ctx.cfg?.vcs?.repoRoot ?? "D:/code/yangzhou";
      const sessionId = ctx.cfg?.agent?.wakeSessionPrefix ?? "wake";
      const prompt = `[唤醒] 有未读通知:${f.detail ?? ""}。跑 node D:/code/mianyang/tools/next-work.mjs 取活扫描,按结果自动收尾或取票开工;无活则继续待命。`;
      const r = await agent.spawnSession({ sessionId, prompt, cwd });
      const pid = r?.pid ?? "-";
      return {
        result: `spawned ${sessionId} pid=${pid}:${String(f.detail ?? "").slice(0, 80)}`,
        revert: `结束 ${sessionId} 会话(pid=${pid})`,
      };
    },
  });
}

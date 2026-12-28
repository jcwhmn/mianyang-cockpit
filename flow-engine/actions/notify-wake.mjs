// MIANYANG-77/90:notify-wake —— 通知队列批唤醒:一个活会话消费整批摘要,不再一条一唤。
import { pidAlive } from "../pidlock.mjs";
import { NOTIFY_SUMMARY_MAX, formatNotifySummary, normalizeNotifyQueue } from "../notify-queue.mjs";
import { runStep } from "./step.mjs";
import { recordSession } from "./session-watch.mjs";
export async function notifyWake(ctx) {
  const f = ctx.finding ?? {};
  ctx.state.notifyQueue = normalizeNotifyQueue(ctx.state.notifyQueue);
  const queue = ctx.state.notifyQueue;
  const seq = Number(String(f.key ?? "").match(/:(\d+)$/)?.[1]) || (queue.seq ?? 0) + 1;
  const pending = [...(queue.items ?? [])];
  return runStep(ctx, {
    key: f.key ?? `notify-wake:batch:${seq}`,
    intent: `批唤醒会话:${pending.length} 项通知摘要`,
    ticket: f.ticket ?? null,
    action: "notify-wake",
    tier: ctx.tier ?? "auto",
    run: async () => {
      if (!pending.length) return { skipped: "通知队列为空" };
      const agent = ctx.adapters?.agent;
      if (!agent?.spawnSession) throw new Error("notify-wake: 缺 agent 适配器");
      // MIANYANG-88:单飞 —— 已有活着的唤醒会话就不起新的。通知积压时一条一唤会同时登起多个后台会话,
      // 每个都把自己当开发方去干活(YPJ-660 被 6 个写手同时改同一 worktree 实锤)。
      const live = Object.values(ctx.state?.sessions ?? {}).find(
        (s) => s?.stage === "notify-wake" && pidAlive(s.pid),
      );
      if (live) return { skipped: `唤醒会话仍在跑 pid=${live.pid},不起第二个` };
      const prefix = ctx.cfg?.agent?.wakeSessionPrefix ?? "wake-";
      const sessionId = `${prefix}batch-${seq}`;
      const cwd = ctx.cfg?.vcs?.repoRoot ?? "D:/code/yangzhou";
      const summary = formatNotifySummary(pending, { max: ctx.cfg?.notify?.queueSummaryMax ?? NOTIFY_SUMMARY_MAX });
      const total = pending.reduce((n, e) => n + (Number(e.count) || 1), 0);
      const prompt = `[唤醒] 有 ${pending.length} 项待处理通知(展开 ${total} 条,按票聚合):\n${summary}\n跑 node D:/code/mianyang/tools/next-work.mjs 取活扫描,按结果做收尾(建 PR/合并/派活/通知/清障)。**不要自己实现票、不要在工作区跑 gradle/playwright**:开工归引擎派的 dev 会话,你抢着干会让同一个 worktree 里出现两个写手互相锁死。无活则继续待命。`;
      const r = await agent.spawnSession({ sessionId, prompt, cwd });
      const pid = r?.pid;
      if (!pid) throw new Error(`${sessionId} spawn 未返回 pid`); // 「没起来」不许记 done(MIANYANG-37)
      // 批次转 inflight(等会话收尾出队/异常死亡回队)
      queue.items = (queue.items ?? []).filter((e) => !pending.includes(e));
      queue.inflight = { sessionId, entries: pending, seq, at: new Date(ctx.now ?? Date.now()).toISOString() };
      queue.seq = seq;
      // MIANYANG-95:台账 startedAt 必须是真实 spawn 时刻(本轮 cycle 开始时间能比 spawn 早 20s,
      // 超过 session-watch 的 5s 身份容差 → 活会话被判 dead → 通知整批回队 + 每分钟重起,自激)
      recordSession(ctx.state, { sessionId, pid, ticket: f.ticket ?? null, stage: "notify-wake", cwd, action: "notify-wake", now: Date.now(), startedAtMs: r?.startedAtMs ?? 0 });
      return {
        result: `spawned ${sessionId} pid=${pid}:${pending.length} 项通知`,
        revert: `结束 ${sessionId} 会话(pid=${pid})`,
      };
    },
  });
}

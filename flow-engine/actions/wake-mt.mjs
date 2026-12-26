// MIANYANG-27(spec flow-engine-S7-dev-session.md):mt-<票> 手测准备/清理会话。
import { mtCleanKey, mtPrepKey } from "../state.mjs";
import { resolveTicketWorktree } from "./wake-dev.mjs";
import { recordSession } from "./session-watch.mjs";
import { runStep } from "./step.mjs";

export function buildMtPrompt(cfg = {}, { ticket, stage = "prep" } = {}) {
  if (stage === "clean") {
    return `[${ticket}] 手测清理:清掉名称带 ${ticket} 的测试数据,回滚 server 到测试前状态,在票面写手测结论后退出。`;
  }
  const test = cfg?.test ?? {};
  const urls = [test.devWeb, test.devApi].filter(Boolean).join(" / ");
  const server = test.infraScript
    ? `起 server(infraScript=${test.infraScript}${urls ? `,dev=${urls}` : ""})`
    : `起 server${urls ? `(${urls})` : ""}`;
  return `[${ticket}] 手测准备:${server};造数据(数据命名带 ${ticket});出手测卡(票面 comment 含「已准备」)后退出。`;
}

export async function wakeMt(ctx) {
  const finding = ctx.finding ?? {};
  const ticket = (ctx.snapshot?.tickets ?? []).find((t) => t.number === finding.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const stage = finding.action === "mt-clean" ? "clean" : "prep";
  const cwd = await resolveTicketWorktree(ctx, ticket);
  if (!cwd) {
    ctx.log?.(`[wake] ${ticket.number} mt-${stage} skip no-worktree`);
    return { status: "skipped", reason: "no-worktree" };
  }
  const agent = ctx.adapters?.agent;
  if (!agent?.spawnSession) throw new Error("wake-mt: 缺 agent 适配器");
  const prefix = ctx.cfg?.agent?.mtSessionPrefix ?? "mt-";
  const sessionId = `${prefix}${ticket.number}`;
  const prompt = buildMtPrompt(ctx.cfg, { ticket: ticket.number, stage });
  const key = stage === "clean" ? mtCleanKey(ticket.number) : mtPrepKey(ticket.number);
  return runStep(ctx, {
    key,
    intent: `${sessionId} ${stage}`,
    ticket: ticket.number,
    action: finding.action ?? "mt-prep-request",
    run: async () => {
      const r = await agent.spawnSession({ sessionId, prompt, cwd });
      const pid = r?.pid ?? "-";
      // MIANYANG-42:mt 会话同进 pid 台账(S7 §2.6)
      recordSession(ctx.state, {
        sessionId, pid: Number(pid), ticket: ticket.number, stage, cwd,
        action: finding.action ?? "mt-prep-request",
      });
      return {
        result: `spawned ${sessionId} ${stage} pid=${pid}`,
        revert: stage === "clean" ? `重跑 ${sessionId} 清理段` : `结束 ${sessionId} 会话(pid=${pid})`,
      };
    },
  });
}

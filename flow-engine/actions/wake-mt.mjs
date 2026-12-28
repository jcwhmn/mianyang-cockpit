// MIANYANG-27(spec flow-engine-S7-dev-session.md):mt-<票> 手测准备/清理会话。
import { mtCleanKey, mtPrepKey } from "../state.mjs";
import { resolveTicketWorktree } from "./wake-dev.mjs";
import { recordSession } from "./session-watch.mjs";
import { runStep } from "./step.mjs";

export function buildMtPrompt(cfg = {}, opts = {}) {
  const { ticket, stage = "prep" } = opts;
  if (stage === "clean") {
    return `[${ticket}] 手测清理:清掉名称带 ${ticket} 的测试数据,回滚 server 到测试前状态,在票面写手测结论后退出。`;
  }
  const test = cfg?.test ?? {};
  const urls = [test.devWeb, test.devApi].filter(Boolean).join(" / ");
  if (stage === "exec") {
    // MIANYANG-44:手测执行 —— 清单/环境/数据命名都由 engine 注入,不许自己找
    const list = String(opts.checklist ?? "").trim() || "票面描述(无单独清单,按描述逐项)";
    return `[${ticket}] 手测执行:验证清单原文:${list};环境:${urls || "未配置"};数据命名带 ${ticket}(prep 会话已造);按清单逐项验证,不要改代码;结论写票面 comment:全部过=整行「通过」,任一不过=「失败:<哪项><现象>」;完成后退出。`;
  }
  const server = test.infraScript
    ? `起 server(infraScript=${test.infraScript}${urls ? `,dev=${urls}` : ""})`
    : `起 server${urls ? `(${urls})` : ""}`;
  // MIANYANG-45:环境准入 —— pin 到票分支 + 版本校验,不许测旧码(分支/sha 由 engine 注入,不靠会话自觉)
  const pin = opts.branch
    ? `worktree pin 到 origin/${opts.branch}(git fetch && git checkout --detach origin/${opts.branch})→ rebuild → up`
    : server;
  const verify = opts.devApi && opts.headSha
    ? `;开工前必校验 curl ${opts.devApi}/api/version 的 commit == ${opts.headSha},不符=镜像旧:拒绝测试、票面 comment 报旧 sha 并提示 rebase/rebuild`
    : "";
  return `[${ticket}] 手测准备:${pin}${verify};造数据(数据命名带 ${ticket});出手测卡(票面 comment 含「已准备」,附实测 commit)后退出。`;
}

export async function wakeMt(ctx) {
  const finding = ctx.finding ?? {};
  const ticket = (ctx.snapshot?.tickets ?? []).find((t) => t.number === finding.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const stage = finding.action === "mt-clean" ? "clean" : finding.action === "mt-exec" ? "exec" : "prep";
  const cwd = await resolveTicketWorktree(ctx, ticket);
  if (!cwd) {
    ctx.log?.(`[wake] ${ticket.number} mt-${stage} skip no-worktree`);
    return { status: "skipped", reason: "no-worktree" };
  }
  const agent = ctx.adapters?.agent;
  if (!agent?.spawnSession) throw new Error("wake-mt: 缺 agent 适配器");
  const prefix = ctx.cfg?.agent?.mtSessionPrefix ?? "mt-";
  const sessionId = stage === "exec" ? `${prefix}exec-${ticket.number}` : `${prefix}${ticket.number}`;
  const prompt = buildMtPrompt(ctx.cfg, {
    ticket: ticket.number,
    stage,
    branch: ticket.branch,
    headSha: ticket.headSha ?? ticket.pr?.headSha ?? null,
    devApi: ctx.cfg?.test?.devApi ?? null,
    checklist: ticket.description ?? ticket.body ?? null,
  });
  const key = stage === "clean" ? mtCleanKey(ticket.number) : stage === "exec" ? (finding.key ?? mtExecKey(ticket.number, "nosha")) : mtPrepKey(ticket.number);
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
        startedAtMs: r?.startedAtMs ?? 0,
      });
      return {
        result: `spawned ${sessionId} ${stage} pid=${pid}`,
        revert: stage === "clean" ? `重跑 ${sessionId} 清理段` : `结束 ${sessionId} 会话(pid=${pid})`,
      };
    },
  });
}

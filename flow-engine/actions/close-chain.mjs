// MIANYANG-24(spec flow-engine-S4-actions.md §2.3):PR merged 后收口六步(①-⑥ 各自幂等键/台账)。
import { existsSync, readdirSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { closeChainKey } from "../state.mjs";
import { runStep } from "./step.mjs";

function webhookApplied(activities, prNumber) {
  return (activities ?? []).some((a) => {
    const v = String(a?.newValue ?? "");
    return String(a?.kind ?? "").startsWith("github") && v.includes("pr_merged") && v.includes(`pr #${prNumber}`);
  });
}

function resolveMailboxPings(ctx, ticket, prNumber) {
  const repoRoot = ctx.cfg.vcs?.repoRoot;
  if (!repoRoot) return { result: "no-mailbox", revert: "" };
  const dir = path.join(repoRoot, ".scratch", "mailbox");
  if (!existsSync(dir)) return { result: "no-mailbox", revert: "" };
  const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl") || f.endsWith(".json"));
  let resolved = 0;
  for (const f of files) {
    const file = path.join(dir, f);
    const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const text = JSON.stringify(msg);
      if (msg.resolved === true) continue;
      if (!text.includes(ticket) && !text.includes(`#${prNumber}`)) continue;
      appendFileSync(file, JSON.stringify({ id: msg.id ?? null, resolved: true, ticket, pr: prNumber }) + "\n");
      resolved++;
    }
  }
  return resolved > 0
    ? { result: `resolved ${resolved} ping`, revert: `重发 ping(见 mailbox 记录 ${ticket}/#${prNumber})` }
    : { result: "no-unresolved-ping", revert: "" };
}

export async function closeChain(ctx) {
  const ticket = ctx.snapshot.tickets.find((t) => t.number === ctx.finding.ticket);
  const pr = ticket?.pr;
  if (!pr) return { status: "skipped", reason: "no-pr" };
  const num = pr.number;
  const branch = ticket.branch ?? pr.headRefName ?? "";
  const action = "close-chain";
  const steps = [];

  steps.push(await runStep(ctx, {
    key: closeChainKey(num, 1), intent: `switch ${ctx.cfg.vcs?.mainBranch ?? "main"} && pull --ff-only`, ticket: ticket.number, action,
    run: async () => {
      const r = await ctx.adapters.vcs.pullMain();
      if (!r?.ok) return { skipped: r?.reason ?? "pull-main-failed" };
      return { result: "main-updated", revert: "" };
    },
  }));

  steps.push(await runStep(ctx, {
    key: closeChainKey(num, 2), intent: `delete remote branch ${branch}`, ticket: ticket.number, action,
    run: async () => {
      if (!branch) return { skipped: "no-branch" };
      const sha = await ctx.adapters.vcs.branchRemoteSha(branch);
      if (!sha) return { result: "remote-branch-already-gone", revert: "" };
      await ctx.adapters.vcs.deleteRemoteBranch(branch);
      return { result: `deleted ${branch}`, revert: `git push origin ${sha}:refs/heads/${branch}` };
    },
  }));

  steps.push(await runStep(ctx, {
    key: closeChainKey(num, 3), intent: `verify ${ticket.number} Done (webhook fallback → ask)`, ticket: ticket.number, action,
    run: async () => {
      const doneName = ctx.cfg.stages?.done ?? "Done";
      const fresh = await ctx.adapters.tracker.getItem(ticket.itemId);
      if (fresh?.status === doneName) return { result: "ticket-done", revert: "" };
      const activities = (await ctx.adapters.tracker.listActivity(ticket.itemId)) ?? [];
      if (!webhookApplied(activities, num)) {
        ctx.log?.(`[ask ] fallback-done:${ticket.number} webhook 未推,转 ask 不自动 move`);
        return { result: "ask:webhook 未推", revert: `yz items move ${ticket.number} "${ctx.cfg.stages?.review ?? "In Review"}"` };
      }
      return { result: "ask:webhook 已推但票未 Done", revert: `yz items move ${ticket.number} "${ctx.cfg.stages?.review ?? "In Review"}"` };
    },
  }));

  steps.push(await runStep(ctx, {
    key: closeChainKey(num, 4), intent: `scan parent of ${ticket.number}`, ticket: ticket.number, action,
    run: async () => {
      const parentId = ticket.parentItemId ?? null;
      if (!parentId) return { result: "no-parent", revert: "" };
      const doneName = ctx.cfg.stages?.done ?? "Done";
      const fresh = await ctx.adapters.tracker.getItem(ticket.itemId);
      if (fresh?.status !== doneName) return { skipped: "ticket-not-done" };
      const all = (await ctx.adapters.tracker.listTickets()) ?? [];
      const parent = all.find((x) => x.itemId === parentId);
      if (!parent) return { result: "parent-missing", revert: "" };
      if (parent.status === doneName) return { result: "parent-already-done", revert: "" };
      const children = all.filter((x) => x.parentItemId === parentId);
      if (children.some((c) => c.status !== doneName)) return { skipped: "children-not-done" };
      const oldStatus = parent.status;
      await ctx.adapters.tracker.setStatusByName(parent.itemId, doneName);
      return { result: `parent ${parent.number} → ${doneName}`, revert: `yz items move ${parent.number} "${oldStatus}"` };
    },
  }));

  steps.push(await runStep(ctx, {
    key: closeChainKey(num, 5), intent: `remove worktree for ${ticket.number}`, ticket: ticket.number, action,
    run: async () => {
      const wts = (await ctx.adapters.vcs.listWorktrees()) ?? [];
      const suffix = String(ticket.number).split("-").pop();
      const wt = wts.find((w) => (branch && w.branch === branch) || String(w.path ?? "").endsWith(`-${suffix}`));
      if (!wt) return { result: "no-worktree", revert: "" };
      const root = ctx.cfg.agent?.worktreeRoot ?? "";
      if (!root || !path.resolve(wt.path).startsWith(path.resolve(root) + "-")) {
        return { skipped: `worktree 不在 worktreeRoot 下:${wt.path}` };
      }
      try {
        await ctx.adapters.vcs.worktreeRemove(wt.path);
      } catch (e) {
        // MIANYANG-41:目录被会话/编辑器占用是暂时态 —— 跳过等释放,靠巡检下轮自动补跑;不当一次性失败变僵尸
        if (/used by|占用|EBUSY|EPERM|EACCES|locked|access is denied/i.test(String(e.message ?? e))) {
          return { skipped: `worktree 占用中,等释放后自动重试:${wt.path}` };
        }
        throw e;
      }
      await ctx.adapters.vcs.worktreePrune();
      return { result: `removed ${wt.path}`, revert: `git worktree add ${wt.path} ${branch}`.trim() };
    },
  }));

  steps.push(await runStep(ctx, {
    key: closeChainKey(num, 6), intent: `resolve ping for ${ticket.number}`, ticket: ticket.number, action,
    run: async () => resolveMailboxPings(ctx, ticket.number, num),
  }));

  return { status: "done", steps };
}

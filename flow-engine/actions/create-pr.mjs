// MIANYANG-24(spec flow-engine-S4-actions.md §2.2):create-pr —— QA 全绿无 manual / 手测通过。
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createPrKey } from "../state.mjs";
import { runStep } from "./step.mjs";

export async function createPr(ctx) {
  const ticket = ctx.snapshot.tickets.find((t) => t.number === ctx.finding.ticket);
  if (!ticket) return { status: "skipped", reason: "no-ticket" };
  const branch = ticket.branch ?? ticket.pr?.headRefName ?? "";
  if (!branch) return { status: "skipped", reason: "no-branch" };
  const sha = ticket.headSha ?? ticket.pr?.headSha ?? "nosha";
  const key = createPrKey(ticket.number, sha);
  const repo = ctx.cfg.vcs?.repo ?? "";
  return runStep(ctx, {
    key,
    intent: `gh pr create --head ${branch}`,
    ticket: ticket.number,
    action: "create-pr",
    run: async () => {
      const existing = await ctx.adapters.vcs.findOpenPr(branch);
      if (existing) {
        return { result: `existing #${existing.number}`, revert: `gh pr close ${existing.number} --repo ${repo}` };
      }
      const repoRoot = ctx.cfg.vcs?.repoRoot;
      if (!repoRoot) throw new Error("create-pr: 缺 vcs.repoRoot");
      const bodyPath = path.join(repoRoot, ".scratch", `flow-pr-body-${ticket.number}.md`);
      mkdirSync(path.dirname(bodyPath), { recursive: true });
      writeFileSync(bodyPath, `${ticket.number} ${ticket.title ?? ""}\n\n自动建 PR(MIANYANG-24);分支 ${branch}。\n`);
      try {
        const created = await ctx.adapters.vcs.createPr({
          head: branch,
          base: ctx.cfg.vcs?.mainBranch ?? "main",
          title: `${ticket.number}: ${ticket.title ?? ""}`.trim(),
          bodyFile: bodyPath,
        });
        return { result: `created #${created.number} ${created.url}`, revert: `gh pr close ${created.number} --repo ${repo}` };
      } finally {
        try {
          unlinkSync(bodyPath);
        } catch {
          /* 临时 body 已删 */
        }
      }
    },
  });
}

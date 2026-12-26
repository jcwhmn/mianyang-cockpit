// MIANYANG-66(G7):qa-run —— 队列有票且 Runner 活 → 无需动作;Runner 死 → 交给 restart-qa。
import { restartQa } from "./restart-qa.mjs";

export async function qaRun(ctx) {
  const qa = ctx.snapshot?.qa ?? {};
  if (qa.lockAlive) {
    ctx.log?.(`[qa-run] QA Runner 活着(pid=${qa.lockPid ?? "?"}),队列由它自取,无需动作`);
    return { status: "skipped", reason: "runner-alive" };
  }
  ctx.log?.("[qa-run] QA Runner 已死,转交 restart-qa");
  return restartQa(ctx);
}

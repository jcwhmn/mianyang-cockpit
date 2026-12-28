// MIANYANG-66(G7):QA 自愈 —— restart-qa:lock 判活 → 死则清 stale lock 并 detached 拉起 qa-runner。
// windowsHide: true 是硬约束(弹窗即 bug);幂等由 judge 的 qa-restart:<hour> 键 + runStep 台账兜底。
import { spawn } from "node:child_process";
import { openSync, unlinkSync } from "node:fs";
import path from "node:path";
import { runStep } from "./step.mjs";
import { pidAlive, readLockPid } from "../pidlock.mjs";
import { workerLockPath } from "../adapters/runner-qa.mjs";

export async function restartQa(ctx) {
  const cfg = ctx.cfg ?? {};
  const automation = cfg.automation ?? {};
  const runsDir = automation.runsDir ?? "";
  const qaScript = automation.qaScript ?? "";
  const qaCwd = automation.qaCwd ?? cfg.automation?.boss?.cwd ?? process.cwd();
  // MIANYANG-92:判活与 qa-runner 自己的单实例锁对齐 worker.lock(qa-runner.lock 只是跑 lane 期间的锁,
  // 空闲时不存在 —— 旧码据此每小时误判「已死」并拉起一个立刻拒绝双开退出的新进程,刷屏「QA 自愈」)
  const lockFile = workerLockPath(cfg);
  const finding = ctx.finding ?? {};
  let pid = null;
  try {
    pid = readLockPid(lockFile);
  } catch {
    pid = null; // 无锁文件 = runner 没在跑
  }
  if (pid && pidAlive(pid)) {
    ctx.log?.(`[restart-qa] QA Runner 活着(pid=${pid}),不重复起`);
    return { status: "skipped", reason: "lock-alive" };
  }
  return runStep(ctx, {
    key: finding.key ?? `qa-restart:${new Date(ctx.now ?? Date.now()).toISOString().slice(0, 13)}`,
    intent: `restart QA Runner(node ${qaScript},cwd=${qaCwd})`,
    ticket: null,
    action: "restart-qa",
    run: async () => {
      // 清 stale lock(singleton 拒绝第二实例的前提是锁文件不指向活进程)
      try { unlinkSync(lockFile); } catch { /* 无锁文件 = 本就没有 */ }
      const logFile = automation.supervise?.logFile ?? path.join(runsDir, "qa-runner.log");
      let out;
      try {
        out = openSync(logFile, "a");
      } catch {
        out = "ignore"; // 日志打不开也不能挡自愈
      }
      // MIANYANG-65:注入 spawn 供单测;生产用 child_process.spawn
      const spawnFn = ctx.deps?.spawn ?? spawn;
      const child = spawnFn(process.execPath, [qaScript], {
        cwd: qaCwd,
        detached: true,
        windowsHide: true, // 硬约束:可见窗口 = bug
        stdio: ["ignore", out, out],
      });
      child.unref?.();
      const pid2 = child.pid ?? null;
      ctx.log?.(`[restart-qa] QA Runner 已拉起 pid=${pid2}(log=${logFile})`);
      // 成功后告警一条「QA 已自愈」(失败会在上面 throw → runStep 落 state.failed)
      const notifier = ctx.adapters?.notifier;
      if (notifier?.send) {
        await notifier.send({
          category: "alert",
          text: `[QA 自愈] qa-runner 原 pid=${pid ?? "无"} 已死,已清 stale lock 并重新拉起 pid=${pid2}`,
          state: ctx.state,
        });
      } else {
        ctx.log?.("[restart-qa] 无 notifier,自愈结果只记台账");
      }
      return { result: `restart-qa pid=${pid2}`, revert: "" };
    },
  });
}

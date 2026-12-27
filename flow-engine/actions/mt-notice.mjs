// MIANYANG-16:票转 Manual Test → 同一轮并发叫两路(Slack 卡片 + 本机 Windows toast)。纯通知,不改票。
import { runStep } from "./step.mjs";

/** 手测位置:票在自己库的详情页(cockpit/yangzhou web `/<prefix>/i/<itemId>`);拿不到 itemId 就退回 web 根。 */
export function manualTestUrl(cfg = {}, ticket = {}) {
  const web = String(cfg?.test?.prodWeb ?? "").replace(/\/+$/, "");
  if (!web) return "";
  const prefix = String(ticket.number ?? "").split("-")[0];
  return ticket.itemId && prefix ? `${web}/p/${prefix}/i/${ticket.itemId}` : web;
}

export function buildMtNotice(cfg, ticket) {
  const where = manualTestUrl(cfg, ticket);
  const title = `[${ticket.number}] 转 Manual Test`;
  const head = `${ticket.title ?? ""}`;
  return {
    title,
    body: `${head}\n手测:${where || "见票面"}`,
    text: `${title}\n${head}\n手测:${where || "见票面"}`,
  };
}

export async function notifyManualTest(ctx) {
  const f = ctx.finding ?? {};
  const ticket = (ctx.snapshot?.tickets ?? []).find((t) => t.number === f.ticket) ?? { number: f.ticket };
  const notice = buildMtNotice(ctx.cfg, ticket);
  return runStep(ctx, {
    key: f.key,
    intent: `手测呼叫 ${ticket.number}`,
    ticket: ticket.number,
    action: "mt-notice",
    run: async () => {
      const routes = [];
      if (ctx.adapters?.notifier?.send) {
        routes.push(["slack", ctx.adapters.notifier.send({ ticket: ticket.number, category: "action", text: notice.text, state: ctx.state })]);
      }
      if (ctx.adapters?.toast?.send) {
        routes.push(["toast", ctx.adapters.toast.send({ title: notice.title, body: notice.body })]);
      }
      if (!routes.length) {
        ctx.log?.(`[mt-notice] ${ticket.number} 无 notifier/toast,只记台账`);
        return { result: "no-notifier", revert: "无需回退(纯通知)" };
      }
      const settled = await Promise.allSettled(routes.map(([, p]) => p));
      // 通道自报 ok:false(非 windows / enabled:false / 测试进程)不算发出,否则挡住「全挂」判定 = 哑巴失败
      const failed = settled
        .map((r, i) => {
          if (r.status === "rejected") return `${routes[i][0]}:${r.reason?.message ?? r.reason}`;
          if (r.value?.ok === false) return `${routes[i][0]}:${r.value.via ?? "disabled"}`;
          return null;
        })
        .filter(Boolean);
      if (failed.length) ctx.log?.(`[warn] mt-notice ${ticket.number} 部分发送失败:${failed.join(" / ")}`);
      // 至少一路到了算发出;两路全挂才抛错落 state.failed(下轮重试)
      if (failed.length === routes.length) throw new Error(`手测呼叫全部失败:${failed.join(" / ")}`);
      const via = routes.map(([name], i) => (settled[i].status === "fulfilled" && settled[i].value?.ok !== false ? name : null)).filter(Boolean).join("+");
      return { result: `notified ${via}`, revert: "无需回退(纯通知)" };
    },
  });
}
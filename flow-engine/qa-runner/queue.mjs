// YPJ-481(spec 0292 §5 A/B):取票与前置数据推导——纯函数,全部可单测。
import { retryDelayMs } from "./verdict.mjs";

/** QA 入口时刻:最近一条 status_changed → QA。 */
export function qaEntryAt(activities, qaStatusName) {
  const hits = activities.filter(
    (a) => a.kind === "status_changed" && a.newValue === qaStatusName,
  );
  if (hits.length === 0) return null;
  return hits.map((a) => a.createdAt).sort().at(-1);
}

/** 返工次数:进入 QA 的次数(A4 排序用,>=2 即返工票)。 */
export function reworkCount(activities, qaStatusName) {
  return activities.filter((a) => a.kind === "status_changed" && a.newValue === qaStatusName)
    .length;
}

/**
 * 原开发者(spec §2):票当前已挂在别人(非 QA)名下 → 就是那个人;
 * 已挂在 QA 名下 → 取最近一条「指派/改派/认领」中 newValue === QA 显示的记录,其 oldValue 即开发。
 * 返回 {memberId, name} 或 null(→ B5 异常分支)。
 */
export function resolveDeveloper({ item, activities, members, qaMemberName }) {
  const byName = (name) => {
    const hit = members.filter((m) => m.displayName === name);
    return hit.length === 1 ? { memberId: hit[0].memberId, name } : null;
  };
  if (item.assignee && item.assignee !== qaMemberName) return byName(item.assignee);
  const handoffs = activities
    .filter(
      (a) =>
        (a.kind === "reassigned" || a.kind === "assigned" || a.kind === "claimed") &&
        a.newValue === qaMemberName,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const last = handoffs.at(-1);
  return last?.oldValue ? byName(last.oldValue) : null;
}

/**
 * 队列(spec §5 A3/A4):只取 QA 票;返工票优先,同批按 QA 入口时刻升序。
 * 入参全部为已取数据(items/details/activities/members),纯计算。
 * entries: [{item, activities}] —— details 为 item 详情(gitRefs)。
 */
export function buildQueue({ entries, members, qaMemberName, qaStatusName = "QA" }) {
  const rows = [];
  for (const { item, detail, activities } of entries) {
    const entryAt = qaEntryAt(activities, qaStatusName);
    if (!entryAt) continue; // 无 QA 历史:不足以判定,跳过(不猜)
    rows.push({
      itemId: item.itemId,
      number: item.number,
      title: item.title,
      entryAt,
      rework: reworkCount(activities, qaStatusName) >= 2,
      branch: (detail?.gitRefs ?? []).find((g) => g.kind === "branch")?.ref ?? null,
      developer: resolveDeveloper({ item, activities, members, qaMemberName }),
    });
  }
  return rows.sort((a, b) => {
    if (a.rework !== b.rework) return a.rework ? -1 : 1;
    return a.entryAt.localeCompare(b.entryAt);
  });
}

/** A3:同一 (itemId, QA 入口时刻) 已跑过就不再跑(返工会换时刻 → 自然重跑)。 */
export function alreadyDone(state, row) {
  return state.items?.[row.itemId]?.qaEntryAt === row.entryAt;
}

/** YPJ-509(spec 0299)/ YPJ-528(spec 0315):待跑票判定 —— 未 done 且本进程未在退避/未拉黑。 */
export function isRunnable(row, state, attempted, now = Date.now()) {
  if (alreadyDone(state, row)) return false;
  const rec = attempted.get(row.itemId);
  if (!rec) return true;
  return rec.nextAt !== null && rec.nextAt <= now;
}

export function pickRunnable(rows, state, attempted, now = Date.now()) {
  return rows.find((r) => isRunnable(r, state, attempted, now)) ?? null;
}

/**
 * YPJ-528(spec 0315):环境故障记账 —— retryDelayMs 1/3/9 分钟;第 4 次返回 null → 本进程永久拉黑。
 * 返回记录供日志用({attempts, nextAt})。
 */
export function recordEnvFailure(attempted, itemId, now = Date.now()) {
  const attempts = (attempted.get(itemId)?.attempts ?? 0) + 1;
  const delay = retryDelayMs(attempts);
  attempted.set(itemId, { attempts, nextAt: delay === null ? null : now + delay });
  return attempted.get(itemId);
}
/** 时间线左列:时:分;年月日只在日期头(届首/跨天)显示一次,不逐条。全部按本地时区。 */
export function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ymd(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function weekday(iso: string): string {
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(iso).getDay()];
}

/** 日期(YYYY-MM-DD)加减天数;时间线的「更早一天 / 从今天」都按本地日算。 */
export function shiftDay(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

/** 本地今天的 YYYY-MM-DD。不能用 toISOString()(UTC),否则 0–8 点会指到昨天。 */
export function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export type TimelineRow = { kind: 'date'; key: string; date: string } | { kind: 'msg'; key: string; turnIndex: number; msgIndex: number };

/**
 * 渲染序列:日期头(跨天或会话首)+ 消息行。纯函数,单测覆盖。
 * 会话内 model 切换标记也在此算:out 消息的 model 与上一个 out 不同 → 切换点。
 * (timeline API 目前只给每轮 models;逐条 model 随 badge 在 W5 补,这里预留)
 */
export function rowsWithDateHeaders(turns: Array<{ startedAt: string; messages: Array<{ ts: string }> }>): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let lastDate = '';
  turns.forEach((turn, turnIndex) => {
    turn.messages.forEach((msg, msgIndex) => {
      const date = ymd(msg.ts || turn.startedAt);
      if (date !== lastDate) {
        rows.push({ kind: 'date', key: `date-${date}`, date });
        lastDate = date;
      }
      rows.push({ kind: 'msg', key: `${turnIndex}-${msgIndex}`, turnIndex, msgIndex });
    });
  });
  return rows;
}

/** MIANYANG-29:auto-model 配置的纯逻辑(校验/链操作/序列化)。校验口径对齐扩展 parseConfig。 */

export type TimeWindow = { from: number; to: number; chain: string[] };

export type AutoModelConfig = {
  chain: string[];
  timeWindows: TimeWindow[];
  models: Record<string, string>;
  cooldownMs: number;
  cooldownEscalatedMs: number;
  neverAutoSelect: string[];
};

export type AutoModelSettings = {
  path: string;
  exists: boolean;
  raw?: string;
  error?: string;
  config: AutoModelConfig;
};

/** 与扩展 DEFAULT_CONFIG / 后端 DEFAULT_JSON 同值(三处一致,单测对比链与冷却)。 */
export const DEFAULT_CONFIG: AutoModelConfig = {
  chain: ['zai', 'agent-plan', 'qianfan'],
  timeWindows: [{ from: 0, to: 8, chain: ['qianfan', 'zai', 'agent-plan'] }],
  models: {
    zai: 'glm-5.3-flash',
    'agent-plan': 'deepseek-v4.1-flash-economy',
    qianfan: 'deepseek-v4.1-flash',
  },
  cooldownMs: 5 * 60 * 60 * 1000,
  cooldownEscalatedMs: 24 * 60 * 60 * 1000,
  neverAutoSelect: ['deepseek'],
};

const nonEmptyStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.length > 0);

/** 返回第一条错误;null = 合法。与后端 PUT 的 400 原因逐条对应。 */
export function validateConfig(body: unknown): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return 'config 必须是 JSON 对象';
  const o = body as Record<string, unknown>;
  if ('chain' in o && !nonEmptyStrings(o.chain)) return 'chain 必须是非空字符串数组';
  if ('neverAutoSelect' in o && !nonEmptyStrings(o.neverAutoSelect)) return 'neverAutoSelect 必须是非空字符串数组';
  if ('timeWindows' in o) {
    if (!Array.isArray(o.timeWindows)) return 'timeWindows 必须是数组';
    for (const w of o.timeWindows) {
      if (w === null || typeof w !== 'object' || Array.isArray(w)) return 'timeWindows 每项必须是对象';
      const { from, to, chain } = w as Record<string, unknown>;
      if (!Number.isInteger(from) || (from as number) < 0 || (from as number) > 23) return 'timeWindows.from 必须是 0–23 整数';
      if (!Number.isInteger(to) || (to as number) < 1 || (to as number) > 24) return 'timeWindows.to 必须是 1–24 整数';
      if ((to as number) <= (from as number)) return 'timeWindows.to 必须大于 from';
      if ('chain' in (w as Record<string, unknown>) && !nonEmptyStrings(chain)) return 'timeWindows.chain 必须是非空字符串数组';
    }
  }
  if ('models' in o) {
    const m = o.models;
    if (m === null || typeof m !== 'object' || Array.isArray(m)) return 'models 必须是对象';
    for (const [, v] of Object.entries(m as Record<string, unknown>)) {
      if (typeof v !== 'string' || v.length === 0) return 'models 的值必须是非空 model id';
    }
  }
  for (const key of ['cooldownMs', 'cooldownEscalatedMs'] as const) {
    if (key in o) {
      const v = o[key];
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return `${key} 必须是正数`;
    }
  }
  return null;
}

/** 上移/下移(边界不动),返回新数组(不改原值)。 */
export function moveItem<T>(list: T[], index: number, delta: number): T[] {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item);
  return next;
}

/** 追加(去重、去空白);空串原样返回。 */
export function addItem(list: string[], value: string): string[] {
  const v = value.trim();
  if (!v || list.includes(v)) return list;
  return [...list, v];
}

export function removeItem<T>(list: T[], index: number): T[] {
  if (index < 0 || index >= list.length) return list;
  return list.filter((_, i) => i !== index);
}

/** 时段窗回显:`0–8` / `8–14`。 */
export function windowLabel(w: TimeWindow): string {
  return `${w.from}–${w.to}`;
}

/** 提交前只留用户显式改过的字段?不 —— 整份发,便于人看懂文件内容;这里做深拷贝防外部改。 */
export function cloneConfig(c: AutoModelConfig): AutoModelConfig {
  return {
    ...c,
    chain: [...c.chain],
    timeWindows: c.timeWindows.map((w) => ({ ...w, chain: [...w.chain] })),
    models: { ...c.models },
    neverAutoSelect: [...c.neverAutoSelect],
  };
}
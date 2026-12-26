// YPJ-596(spec 0357):M1 接口复测——同口径 8 次取 p50/p95 + 响应体大小。
// 用法:node script/m1-measure.mjs <baseURL> <token> [project]
// 只读:全部 GET。
const [base, token, project = "YPJ"] = process.argv.slice(2);
if (!base || !token) {
  console.error("用法: node script/m1-measure.mjs <baseURL> <token> [project]");
  process.exit(1);
}

const paths = [
  `/api/projects/${project}/board`,
  `/api/projects/${project}/items`,
  `/api/projects/${project}/groups?level=1`,
  `/api/projects/${project}`,
  `/api/projects/${project}/members`,
  `/api/projects/${project}/milestones`,
  `/api/projects/${project}/releases`,
  `/api/favorites`,
  `/api/notifications`,
];

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[i];
}

async function measure(path, n = 8) {
  const times = [];
  let size = 0;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.text();
    times.push(performance.now() - t0);
    if (i > 0) size = body.length; // 首调预热不计,大小取稳定态
    if (!res.ok) return { path, status: res.status };
  }
  const stable = times.slice(1).sort((a, b) => a - b); // 排除首调预热
  return {
    path,
    p50: Math.round(pct(stable, 50)),
    p95: Math.round(pct(stable, 95)),
    kb: Math.round(size / 1024),
    n: stable.length,
  };
}

const rows = [];
for (const p of paths) rows.push(await measure(p));
for (const r of rows) {
  if (r.status) console.log(`${r.path}\t${r.status} 失败`);
  else console.log(`${r.path}\tp50=${r.p50}ms\tp95=${r.p95}ms\t${r.kb}KB`);
}
// MIANYANG-69(静默守卫,G13):静态扫描 spawn/execFile*/execSync/Start-Process,缺 windowsHide(或 -WindowStyle Hidden)即失败。
// 用法:
//   node script/check-silent.mjs [目录...]   # 缺省扫 flow-engine 全部 + ../../yangzhou/script/qa-runner(存在时);违例 → 退出 1
//   node script/check-silent.mjs --smoke     # 冒烟:dry-run --once 一轮期间采样可见窗口,>0 记 warning(不失败)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const FLOW_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CALL_RE = /\b(?:spawn|spawnSync|execFile|execFileSync|execSync)\s*\(/g;
const START_PROCESS_RE = /\bStart-Process\b/g;

/** 去注释(ps1 的 # 与 mjs 的 //)+ 去 silent-allow 标记行,防文档/自测误报。 */
function stripComments(text) {
  return text
    .split("\n")
    .filter((l) => !/silent-allow/.test(l))
    .map((l) => (/\.ps1?$/.test(l) ? l : l).replace(/(^|\s)(#|\/\/).*/, ""))
    .join("\n");
}

/** 提取从 open 起括号配平的片段(上限 800 字符,防畸形文件拖死)。 */
function balancedSegment(text, start) {
  let depth = 0, i = start;
  for (; i < text.length && i - start < 800; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  return text.slice(start, start + 800);
}

export function scanText(rawText, label) {
  const text = stripComments(rawText);
  const bad = [];
  for (const m of text.matchAll(CALL_RE)) {
    const seg = balancedSegment(text, m.index + m[0].length - 1);
    if (!/windowsHide\s*:\s*true/.test(seg)) {
      const line = text.slice(0, m.index).split("\n").length;
      bad.push(`${label}:${line} ${m[0].trim()} 缺 windowsHide:true`);
    }
  }
  // ps1:Start-Process 逐行看(可跨同行尾部);同行必须带 -WindowStyle Hidden
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (START_PROCESS_RE.test(lines[i]) && !/-WindowStyle\s+Hidden/.test(lines[i])) {
      bad.push(`${label}:${i + 1} Start-Process 缺 -WindowStyle Hidden`);
    }
    START_PROCESS_RE.lastIndex = 0;
  }
  return bad;
}

function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (e === "node_modules" || e === ".git") continue;
      walk(p, out);
    } else if (/\.(mjs|ps1)$/.test(e) && !/\.test\./.test(e)) out.push(p);
  }
  return out;
}

export function scanDirs(dirs) {
  const bad = [];
  for (const dir of dirs) {
    for (const file of walk(dir)) {
      bad.push(...scanText(readFileSync(file, "utf8"), file));
    }
  }
  return bad;
}

export function defaultDirs() {
  const dirs = [FLOW_ROOT];
  const qa = resolve(FLOW_ROOT, "..", "..", "yangzhou", "script", "qa-runner");
  try { if (statSync(qa).isDirectory()) dirs.push(qa); } catch {}
  return dirs;
}

/** 冒烟:一轮 dry-run --once 期间用 catch-window.ps1 采样可见窗口;>0 记 warning(不失败)。 */
export function smoke({ seconds = 60 } = {}) {
  const catchWin = join(FLOW_ROOT, "script", "catch-window.ps1");
  const sampler = spawnSync("powershell", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
    "-File", catchWin, "-Seconds", String(seconds),
  ], { windowsHide: true, encoding: "utf8", timeout: (seconds + 30) * 1000, maxBuffer: 4 * 1024 * 1024 });
  const once = spawnSync(process.execPath, ["main.mjs", "--dry-run", "--once"], {
    cwd: FLOW_ROOT, windowsHide: true, encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
  });
  const visible = (sampler.stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  return { onceStatus: once.status, onceStdout: (once.stdout ?? "").slice(-400), visible };
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--smoke")) {
    const r = smoke({});
    console.log(`[smoke] --once 退出码=${r.onceStatus};期间可见窗口 ${r.visible.length} 个`);
    for (const l of r.visible) console.warn(`[warn] 可见窗口:${l}`);
    console.log(r.onceStdout);
    return 0;
  }
  const dirs = argv.length ? argv.map((d) => resolve(d)) : defaultDirs();
  const bad = scanDirs(dirs);
  if (bad.length) {
    console.error(`[check-silent] ${bad.length} 处违例:`);
    for (const b of bad) console.error(`  ${b}`);
    return 1;
  }
  console.log(`[check-silent] OK(扫 ${dirs.length} 个目录,0 违例)`);
  return 0;
}

// 直接执行才跑 CLI;被测试 import 时不执行
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}

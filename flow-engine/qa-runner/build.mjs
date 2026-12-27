// YPJ-481(spec 0292 §5 C / §6):重建 test 容器 + 健康探针 + 端口预检。
// 容器重建**只走** script/app-infra.ps1(内含 bootJar + 复制 backend/app.jar + compose build,契约单点)。
import { copyFileSync, existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./proc.mjs";

const tail = (s, n = 40) => s.trim().split(/\r?\n/).slice(-n).join("\n");

function ps(scriptPath, args, { cwd, timeoutMs }) {
  return run(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
    { cwd, timeoutMs },
  );
}

/**
 * compose 的 ${YANGZHOU_ATTACHMENT_ACCESS_KEY} 来自 infra/compose/.env(被 gitignore),
 * 新建 worktree 必然缺 → 空凭据 → S3 bean 起不来 → 容器反复退出。
 * QA worktree 缺该文件时从主 checkout 复制(同机同 rustfs,凭据同源)。
 */
const LOCAL_FILES = [
  "infra/compose/.env", // rustfs 附件凭据(compose 插值)
  "backend/script/http-client.private.env.json", // api.http 登录凭据
];

export function ensureLocalFiles(repoRoot, mainRepoRoot, log = () => {}) {
  const missing = [];
  for (const rel of LOCAL_FILES) {
    const target = path.join(repoRoot, rel);
    if (existsSync(target)) continue;
    const source = path.join(mainRepoRoot, rel);
    if (!existsSync(source)) {
      missing.push(rel); // 主 checkout 也没有 → 由调用方判为环境故障
      continue;
    }
    copyFileSync(source, target);
    log(`已从主 checkout 复制 ${rel}`);
  }
  return missing;
}

/** C2/C4/C5:先 build(bootJar + 镜像)再 up;失败按「构建/环境」分。 */
export async function rebuildTest({ repoRoot, mainRepoRoot, timeouts, log = () => {} }) {
  const missing = ensureLocalFiles(repoRoot, mainRepoRoot, log);
  if (missing.length > 0) {
    return { ok: false, faultClass: "env", detail: `缺本机配置文件(主 checkout 也没有):${missing.join(", ")}` };
  }
  const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const script = process.env.YZ_APP_INFRA ?? path.join(ENGINE_DIR, "script", "app-infra.ps1");
  log("app-infra build test(含 bootJar + 镜像)…");
  const build = await ps(script, ["build", "test"], { cwd: repoRoot, timeoutMs: timeouts.compose });
  if (build.code !== 0) {
    // bootJar 失败 = 编译错(构建故障);docker 失败 = 环境故障。以输出关键词区分。
    const isCompile = /bootJar 失败|compileKotlin|error:|error\(/.test(build.stdout + build.stderr);
    return {
      ok: false,
      faultClass: isCompile ? "build" : "env",
      detail: tail(build.stderr || build.stdout),
    };
  }
  log("app-infra up test…");
  const up = await ps(script, ["up", "test"], { cwd: repoRoot, timeoutMs: timeouts.compose });
  if (up.code !== 0) return { ok: false, faultClass: "env", detail: tail(up.stderr || up.stdout) };
  const healthy = await waitHealthy(timeouts.health);
  if (!healthy) return { ok: false, faultClass: "env", detail: "8082 在超时内无 HTTP 响应" };
  return { ok: true };
}

/** C5:/api/version 是 permitAll 的轻端点 → 必须 200 才算「应用真在跑」(单纯 TCP 有响应可能是半死)。 */
export async function waitHealthy(timeoutMs, url = "http://127.0.0.1:8082/api/version") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (r.status === 200) return true;
    } catch {
      /* 未起 */
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
  return false;
}

/** C6/C7:端口被占(含「非容器进程」语义由调用方结合上下文判断)。 */
export function portBusy(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port }, () => {
      sock.destroy();
      resolve(true);
    });
    sock.on("error", () => resolve(false));
    sock.setTimeout(2_000, () => {
      sock.destroy();
      resolve(false);
    });
  });
}
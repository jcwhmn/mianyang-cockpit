// YPJ-481(spec 0292 §6):子进程执行 + 超时杀进程树(Windows 用 taskkill /T /PID,禁 /IM)。
import { spawn } from "node:child_process";

/**
 * @returns {Promise<{code:number|null, stdout:string, stderr:string, timedOut:boolean}>}
 */
export function run(cmd, args, { cwd, timeoutMs, env, shell = false, onLine } = {}) {
  return new Promise((resolve) => {
    // compose 插值里进程 env 优先于 infra/compose/.env:壳进程若带空的 YANGZHOU_ATTACHMENT_*(空串),
    // 重建的 test 容器会拿到空凭据 → S3 bean 启动即崩(YPJ-630 QA 打回实锤)。空串一律剔除,交给 .env 兜底。
    const merged = { ...process.env, ...env };
    for (const k of Object.keys(merged))
      if (k.startsWith("YANGZHOU_ATTACHMENT_") && merged[k] === "") delete merged[k];
    const child = spawn(cmd, args, {
      cwd,
      shell,
      env: merged,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let buf = "";
    const timer =
      timeoutMs &&
      setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, timeoutMs);
    child.stdout.on("data", (d) => {
      const s = d.toString();
      stdout += s;
      if (onLine) {
        buf += s;
        const parts = buf.split("\n");
        buf = parts.pop();
        for (const line of parts) onLine(line);
      }
    });
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(e.message), timedOut });
    });
    // exit 立刻返回会丢掉最后一段 stdout(冒烟实锤:api.http 全绿却解析不到摘要行 → 假红);
    // close 又会被「孙进程持有管道」拖住假卡死。折中:close 优先,exit 后给 800ms 冲刷窗口。
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (onLine && buf) onLine(buf);
      resolve({ code, stdout, stderr, timedOut });
    };
    child.on("close", (code) => finish(code));
    child.on("exit", (code) => setTimeout(() => finish(code), 800));
  });
}

export function killTree(pid) {
  if (!pid) return;
  spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true }).on("error", () => {});
}

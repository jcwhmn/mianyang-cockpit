// YPJ-548(spec 0319):控制台写永不阻塞主循环。
// 实锤(2026-12-17):conhost 被 QuickEdit 选中时控制台写是**同步阻塞**的 —— 「write 返回 false 就丢」拦不住它
// (实测旧代码与丢弃策略都在写满后冻结)。因此 TTY 场景把控制台写挪进子进程(tee):
// 终端停读只堵住 tee 自己,主进程只根据「管道写回 false」丢行。run.log 始终由调用方**先**落盘。
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

// tee 子进程:stdout 继承 console → console.log 的编码/着色与原行为一致;阻塞写只卡住它自己。
const TEE = `
try { process.stdout._handle.setBlocking(true); } catch (e) {}
process.stdin.on("data", (d) => { process.stdout.write(d); });
process.stdin.on("end", () => process.exit(0));
`;

/** 非 TTY(管道/文件):非阻塞写,目的地不读(返回 false)即丢弃本行,不等待 drain。 */
export function consoleWriter(stream) {
  let blocked = false;
  stream.on("drain", () => {
    blocked = false;
  });
  stream.on("error", () => {
    blocked = true; // 控制台关闭/管道断裂:静默降级为只写 run.log
  });
  return (line) => {
    if (blocked) return;
    if (!stream.write(line)) blocked = true;
  };
}

/** TTY:行交给 tee 子进程写;tee 被终端停读堵住 → 管道回 false → 丢弃本行。 */
export function ttyWriter() {
  const child = spawn(process.execPath, ["-e", TEE], { stdio: ["pipe", "inherit", "inherit"], windowsHide: true });
  child.unref(); // 不因 tee 挂住进程退出
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  let blocked = false;
  child.stdin.on("drain", () => {
    blocked = false;
  });
  child.on("exit", () => {
    blocked = true; // tee 没了:永久只写 run.log
  });
  return (line) => {
    if (blocked) return;
    if (!child.stdin.write(line)) blocked = true;
  };
}

/** 控制台出口:TTY 走 tee,其余走非阻塞写。 */
export function consoleSink() {
  return process.stdout.isTTY ? ttyWriter() : consoleWriter(process.stdout);
}

/** run.log 追加:格式固定 `UTC ISO 空格 msg\n`(spec 0314 起机器比对依赖,勿改)。 */
export function fileAppender(file) {
  return (msg) => appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
}

/** 票级日志:先落 run.log(权威证据),再写控制台(可丢)。 */
export function makeLogger({ runDir, qlog }) {
  const toFile = fileAppender(path.join(runDir, "run.log"));
  return (msg) => {
    toFile(msg);
    qlog(msg);
  };
}
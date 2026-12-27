// YPJ-548(spec 0319):控制台写不阻塞主循环(TTY 走 tee 子进程)+ run.log 先落盘。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { consoleWriter, fileAppender, makeLogger } from "./log.mjs";

/** 假 stream:第 failFrom 次 write 起返回 false(模拟目的地不读)。 */
function fakeStream(failFrom = Infinity) {
  const s = new EventEmitter();
  s.lines = [];
  s.write = (line) => {
    s.lines.push(line);
    return s.lines.length < failFrom;
  };
  return s;
}

test("L1:write 返回 false 后丢弃后续行(不等待 drain)", () => {
  const s = fakeStream(1);
  const w = consoleWriter(s);
  w("a");
  w("b");
  w("c");
  assert.deepEqual(s.lines, ["a"], "只写了触发阻塞的那一行,b/c 丢弃");
});

test("L2:drain 后恢复打印", () => {
  const s = fakeStream(1);
  const w = consoleWriter(s);
  w("a");
  w("b");
  s.emit("drain");
  w("c");
  assert.deepEqual(s.lines, ["a", "c"]);
});

test("L3:makeLogger 先落 run.log 再写控制台", () => {
  const runDir = mkdtempSync(path.join(tmpdir(), "qa-log-"));
  try {
    let seen = null;
    const log = makeLogger({ runDir, qlog: () => (seen = readFileSync(path.join(runDir, "run.log"), "utf8")) });
    log("hello");
    assert.match(seen, /hello\n$/, "写控制台时文件里已有该行");
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("L4:run.log 行格式不变(UTC ISO + 空格 + 内容)", () => {
  const runDir = mkdtempSync(path.join(tmpdir(), "qa-log-"));
  try {
    const toFile = fileAppender(path.join(runDir, "run.log"));
    toFile("step ok");
    toFile("step2 ok");
    const lines = readFileSync(path.join(runDir, "run.log"), "utf8").split("\n");
    assert.equal(lines.length, 3, "两行 + 末尾空串");
    assert.match(lines[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z step ok$/);
    assert.match(lines[1], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z step2 ok$/);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

// L5 是这张票的回归断言:旧行为(主线程/worker 内 process.stdout 写)在此场景下冻结主循环。
test("L5:控制台停读(阻塞写)时主循环仍推进 —— tee 路径不被拖死", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "qa-tee-"));
  const tickFile = path.join(dir, "ticks.log");
  const logUrl = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "log.mjs")).href;
  const child = `
    import(${JSON.stringify(logUrl)}).then(({ ttyWriter }) => {
      const { appendFileSync } = require("node:fs");
      const w = ttyWriter(); // 显式走 TTY 路径:tee 子进程继承下面这条「没人读」的管道
      const pad = "x".repeat(4000);
      let n = 0;
      setInterval(() => {
        n++;
        w(\`tick \${n} \${pad}\\n\`);
        appendFileSync(${JSON.stringify(tickFile)}, \`\${n}\\n\`);
      }, 50);
    });`;
  // 父进程**不读** child.stdout → 管道写满 → 模拟控制台停读
  const proc = spawn(process.execPath, ["-e", child], { stdio: ["ignore", "pipe", "inherit"] });
  const count = () => (existsSync(tickFile) ? readFileSync(tickFile, "utf8").trim().split("\n").length : 0);
  try {
    await new Promise((r) => setTimeout(r, 4000)); // 让管道写满(4KB/50ms → ~16 行即满)
    const a = count();
    await new Promise((r) => setTimeout(r, 2000));
    const b = count();
    assert.ok(a > 0, "主循环应已开始推进");
    assert.ok(b > a, `停读期间主循环必须继续推进(a=${a} b=${b})`);
  } finally {
    proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});
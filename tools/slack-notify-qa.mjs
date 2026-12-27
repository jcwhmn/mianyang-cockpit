// 手工测试结果推 Slack(复用 QA Runner 的 webhook 落盘约定 D:/data/mianyang/slack-webhook.txt)。
// 用法: node D:/code/mianyang/tools/slack-notify-qa.mjs "<标题:票号+结论>" "<明细行>" ...
// 消息形状契约:票号+标题在第一行(手机推送只露第一行),与 script/qa-runner/notify.mjs 一致。
import { existsSync, readFileSync } from "node:fs";

const WEBHOOK_FILE = "D:/data/mianyang/slack-webhook.txt";

const [title, ...lines] = process.argv.slice(2);
if (!title) {
  console.error('usage: node script/slack-notify.mjs "<title>" "<line>" ...');
  process.exit(2);
}
const url = process.env.YZ_QA_SLACK_WEBHOOK ?? (existsSync(WEBHOOK_FILE) ? readFileSync(WEBHOOK_FILE, "utf8").trim() : "");
if (!url) {
  console.log("no slack webhook configured");
  process.exit(1);
}

const text = [`🧪 *${title}*`, ...lines].join("\n");
const r = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text }),
  signal: AbortSignal.timeout(15_000),
});
console.log(r.ok ? "slack ok" : `slack ${r.status}: ${await r.text().catch(() => "")}`);
process.exit(r.ok ? 0 : 1);

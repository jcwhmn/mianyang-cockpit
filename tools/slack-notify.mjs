#!/usr/bin/env node
/**
 * Slack 通知出口（MIANYANG-15）:一条命令把票呼叫到 Slack。
 * 设计见 D:/obsidian/projects/mianyang/qa-通知-设计.md
 *
 *   SLACK_WEBHOOK_URL=https://hooks.slack.com/services/... \
 *     node tools/slack-notify.mjs MIANYANG-15 "In Review → QA,请手工验证"
 *   DRY_RUN=1 ... 只打印将发送的 JSON,不发
 *
 * 退出码:0 送达 / 1 Slack 拒收 / 2 用法或配置错。
 */

import { execSync } from "node:child_process";

const [first, ...rest] = process.argv.slice(2);
const isKey = /^[A-Z]+-\d+$/.test(first ?? "");
const key = isKey ? first : undefined;
const text = (isKey ? rest : [first, ...rest].filter(Boolean)).join(" ").trim();
const url = process.env.SLACK_WEBHOOK_URL;

if (!text) {
	console.error("用法:slack-notify.mjs [KEY-N] <正文>");
	process.exit(2);
}
if (!url) {
	console.error("SLACK_WEBHOOK_URL 未设置");
	process.exit(2);
}

// 票号 → 标题/现状态/链接;查不到就只发正文,不让通知因为 CLI 挂了而哑掉。
let headline = "";
if (key) {
	const base = process.env.YANGZHOU_WEB_BASE ?? "http://localhost:3000";
	try {
		// key 已由上面的正则限定为 [A-Z]+-\d+,cli 来自本地配置,故走 shell 拼串是安全的。
		const t = JSON.parse(
			execSync(`${process.env.YANGZHOU_CLI ?? "yz"} items show ${key} --json`, {
				encoding: "utf8",
			}),
		);
		headline = `:test_tube: ${key} ${t.status}:${t.title}\n${base}/p/${key.replace(/-\d+$/, "")}/i/${key}\n`;
	} catch (e) {
		headline = `:test_tube: ${key}\n`;
		console.error(`(查票失败,只发票号:${e.message.split("\n")[0]})`);
	}
}

const payload = { text: headline + text };

if (process.env.DRY_RUN) {
	console.log(JSON.stringify(payload, null, 2));
	process.exit(0);
}

const res = await fetch(url, {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(payload),
});
const body = await res.text();
if (!res.ok) {
	console.error(`Slack 拒收 ${res.status}: ${body}`);
	process.exit(1);
}
console.log(`已送达 Slack (${res.status})`);
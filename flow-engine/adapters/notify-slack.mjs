// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):notify-slack 只留 stub 接口(完整实现归 MIANYANG-25)。

export function createNotifier(cfg, deps = {}) {
  const send = deps.send ?? (async () => {
    throw new Error("notify-slack 未实现(MIANYANG-25)");
  });
  return {
    kind: cfg.notify?.kind ?? "slack-bot",
    async notify(message) {
      return send(message, cfg.notify ?? {});
    },
  };
}

export function createStubNotifier() {
  const sent = [];
  return {
    kind: "slack-stub",
    sent,
    async notify(message) {
      sent.push(message);
      return { stub: true };
    },
  };
}

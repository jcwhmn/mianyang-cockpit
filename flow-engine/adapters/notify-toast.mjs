// MIANYANG-16(spec flow-engine-S5-slack-cards.md §2.3.1):本机 Windows toast 副出口 —— 与 Slack 并发,票转 Manual Test 时弹窗呼叫用户。
import { spawn } from "node:child_process";

// 未打包应用发 toast 需要已注册的 AppUserModelID;PowerShell 自带这条(无需建开始菜单快捷方式)。
export const TOAST_APP_ID = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

// 脚本纯 ASCII(GBK 下中文注释/字面量会碎);标题正文走环境变量,免引号转义。
export const TOAST_PS = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null",
  "$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$x = $t.GetXml()",
  "$n = $x.GetElementsByTagName('text')",
  "[void]$n.Item(0).AppendChild($x.CreateTextNode($env:TOAST_TITLE))",
  "[void]$n.Item(1).AppendChild($x.CreateTextNode($env:TOAST_BODY))",
  `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${TOAST_APP_ID}').Show([Windows.UI.Notifications.ToastNotification]::new($t))`,
].join("; ");

export function createToastNotifier(cfg = {}, deps = {}) {
  const log = deps.log ?? ((m) => console.error(m));
  const spawnImpl = deps.spawn ?? spawn;
  const enabled = (cfg?.notify?.toast?.enabled ?? true) && process.platform === "win32";

  async function send({ title = "mianyang flow-engine", body = "", dryRun = false } = {}) {
    if (dryRun) return { ok: true, via: "dry" };
    if (!enabled) return { ok: false, via: "disabled" };
    // 与 notify-slack 同口径:测试进程不弹真窗(注入 spawn 的单测除外)
    if (process.env.FLOW_ENGINE_TEST && !deps.spawn) return { ok: false, via: "disabled" };
    const child = spawnImpl(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", TOAST_PS],
      {
        env: { ...process.env, TOAST_TITLE: String(title), TOAST_BODY: String(body) },
        // 硬约束:子进程不许弹控制台
        windowsHide: true,
        stdio: "ignore",
        detached: true,
      },
    );
    // 只等「起来了」,不等弹窗进程退出(不拖住整轮)
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
    child.unref();
    return { ok: true, via: "toast" };
  }

  return {
    kind: "windows-toast",
    enabled,
    send(opts) {
      return send(opts).catch((e) => {
        throw new Error(`toast: ${e.message ?? e}`);
      });
    },
    log,
  };
}
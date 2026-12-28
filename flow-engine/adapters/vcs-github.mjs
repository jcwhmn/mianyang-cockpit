// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):vcs-github 适配器(gh CLI + git,只读)。
import { execFile } from "node:child_process";

function defaultExec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      // MIANYANG-61:boss 无控制台,子进程默认新建可见窗口 → 必须 windowsHide
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...opts },
      (err, stdout, stderr) => {
        if (err) reject(new Error(`${cmd} ${args.join(" ")} 失败: ${String(stderr || err.message).trim()}`));
        else resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

function checkFailure(c) {
  const status = String(c.status ?? c.state ?? "").toUpperCase();
  const conclusion = String(c.conclusion ?? c.state ?? "").toUpperCase();
  if (["PENDING", "IN_PROGRESS", "QUEUED", "WAITING", "EXPECTED"].includes(status)) return "pending";
  if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"].includes(conclusion)) return "failure";
  return null;
}

export function normalizeChecks(rollup = []) {
  let pending = false;
  const failing = [];
  for (const c of Array.isArray(rollup) ? rollup : []) {
    const kind = checkFailure(c);
    if (kind === "pending") pending = true;
    else if (kind === "failure") failing.push(c.name || c.context || "check");
  }
  const checksStatus = pending ? "pending" : failing.length ? "failure" : rollup.length ? "success" : "unknown";
  return { checksStatus, failingChecks: failing };
}

export function parsePrList(input) {
  const arr = Array.isArray(input) ? input : JSON.parse(String(input || "[]"));
  return arr.map((p) => {
    const checks = normalizeChecks(p.statusCheckRollup ?? []);
    const state = String(p.state ?? "").toUpperCase();
    return {
      number: Number(p.number),
      state,
      isDraft: Boolean(p.isDraft),
      mergeable: String(p.mergeable ?? "UNKNOWN").toUpperCase(),
      reviewDecision: String(p.reviewDecision ?? ""),
      headRefName: p.headRefName ?? "",
      headSha: p.headRefOid ?? p.headSha ?? "",
      url: p.url ?? "",
      checksStatus: checks.checksStatus,
      failingChecks: checks.failingChecks,
      checksFailureClass: p.checksFailureClass ?? null,
      checksRunId: p.checksRunId ?? p.headRefOid ?? p.headSha ?? null,
      behind: p.mergeable === "BEHIND" || Boolean(p.behind),
    };
  });
}

export function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  for (const raw of String(porcelain || "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.startsWith("worktree ")) {
      cur = { path: line.slice("worktree ".length), branch: null, detached: false };
    } else if (cur && line.startsWith("branch ")) {
      cur.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (cur && line === "detached") {
      cur.detached = true;
    } else if (!line && cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function parseRemoteBranches(output) {
  const out = [];
  for (const line of String(output || "").split(/\r?\n/)) {
    const m = /^([0-9a-f]+)\s+refs\/heads\/(.+)$/.exec(line.trim());
    if (m) out.push({ sha: m[1], branch: m[2] });
  }
  return out;
}

export function createVcs(cfg, deps = {}) {
  const exec = deps.exec ?? defaultExec;
  const repo = cfg.vcs?.repo;
  const repoRoot = cfg.vcs?.repoRoot;
  const mainBranch = cfg.vcs?.mainBranch ?? "main";
  return {
    kind: "github",
    async listRemoteBranches() {
      if (!repoRoot) return [];
      const r = await exec("git", ["-C", repoRoot, "ls-remote", "--heads", "origin"]);
      return parseRemoteBranches(r.stdout);
    },
    async branchRemoteSha(branch) {
      if (!repoRoot || !branch) return "";
      const r = await exec("git", ["-C", repoRoot, "ls-remote", "origin", `refs/heads/${branch}`]);
      const m = /^([0-9a-f]+)\s/.exec(String(r.stdout || "").trim());
      return m ? m[1] : "";
    },
    async deleteRemoteBranch(branch) {
      if (!repoRoot || !branch) throw new Error("deleteRemoteBranch: 缺 branch");
      return exec("git", ["-C", repoRoot, "push", "origin", "--delete", branch]);
    },
    async pullMain() {
      if (!repoRoot) return { ok: false, reason: "缺 vcs.repoRoot" };
      const st = await exec("git", ["-C", repoRoot, "status", "--porcelain", "--untracked-files=no"]);
      if (String(st.stdout || "").trim()) return { ok: false, reason: "main-checkout-dirty" };
      await exec("git", ["-C", repoRoot, "switch", mainBranch]);
      await exec("git", ["-C", repoRoot, "pull", "--ff-only"]);
      return { ok: true };
    },
    async findOpenPr(head) {
      if (!repo || !head) return null;
      const r = await exec("gh", ["pr", "list", "--repo", repo, "--head", head, "--state", "open", "--json", "number,url,headRefName"]);
      const list = JSON.parse(String(r.stdout || "[]"));
      return list[0] ?? null;
    },
    async createPr({ head, base, title, bodyFile }) {
      if (!repo) throw new Error("createPr: 缺 vcs.repo");
      const r = await exec("gh", ["pr", "create", "--repo", repo, "--base", base ?? mainBranch, "--head", head, "--title", title, "--body-file", bodyFile]);
      const m = /\/pull\/(\d+)/.exec(String(r.stdout || ""));
      if (!m) throw new Error(`createPr: 输出无 PR 编号: ${r.stdout}`);
      const number = Number(m[1]);
      const v = await exec("gh", ["pr", "view", String(number), "--repo", repo, "--json", "number,url,headRefName,headRefOid"]);
      const pr = JSON.parse(String(v.stdout || "{}"));
      if (pr.headRefName !== head) throw new Error(`createPr: headRefName 回读不一致 ${pr.headRefName} != ${head}`);
      return { number: pr.number ?? number, url: pr.url ?? m[0], headRefName: pr.headRefName, headSha: pr.headRefOid ?? "" };
    },
    /** MIANYANG-33:按分支路径取出取到本地分支(refs/heads),供 worktree add 使用。 */
    async fetchBranch(branch) {
      if (!repoRoot || !branch) throw new Error("fetchBranch: 缺 repoRoot/branch");
      return exec("git", ["-C", repoRoot, "fetch", "origin", `${branch}:refs/heads/${branch}`]);
    },
    /** MIANYANG-84:重跑一次失败的 workflow run(CI 基建红自愈)。 */
    async rerunCi(runId) {
      if (!repo) throw new Error("rerunCi: 缺 vcs.repo");
      if (runId === null || runId === undefined || runId === "") throw new Error("rerunCi: 缺 runId");
      return exec("gh", ["run", "rerun", String(runId), "--repo", repo]);
    },
    /** MIANYANG-88:worktree 里未提交改动数 —— 「分支无实现 commit」不等于「没在写」,判会话阶段要用。 */
    async dirtyCount(wtPath) {
      if (!wtPath) return null;
      try {
        const r = await exec("git", ["-C", wtPath, "status", "--porcelain"]);
        return String(r.stdout ?? "").split(/\r?\n/).filter((l) => l.trim()).length;
      } catch {
        return null; // 读不到不猜(路径不存在/worktree 已删)
      }
    },

    /** MIANYANG-33:建 worktree(不猜路径,path 由调用方给定)。 */
    async worktreeAdd({ path: wtPath, branch } = {}) {
      if (!repoRoot) throw new Error("worktreeAdd: 缺 vcs.repoRoot");
      if (!wtPath || !branch) throw new Error("worktreeAdd: 缺 path/branch");
      return exec("git", ["-C", repoRoot, "worktree", "add", wtPath, branch]);
    },
    async worktreeRemove(path) {
      if (!repoRoot) throw new Error("worktreeRemove: 缺 vcs.repoRoot");
      const rm = (force) =>
        exec("git", ["-C", repoRoot, "worktree", "remove", ...(force ? ["--force"] : []), path]);
      try {
        return await rm(false);
      } catch (e) {
        // MIANYANG-91:worktree 里只剩未跟踪文件(Windows 的 NUL 之类)时 git 会拒删,导致 Done 票残留 + 失败键永久卡死。
        // 只在「未跟踪文件」这一种情况允许 --force;有已跟踪改动就先如实报错,不吞开发未提交的活。
        const st = await exec("git", ["-C", path, "status", "--porcelain"]).catch(() => null);
        const lines = String(st?.stdout ?? "").split(/\r?\n/).filter((l) => l.trim());
        if (!lines.length || lines.some((l) => !l.startsWith("??"))) throw e;
        return rm(true);
      }
    },
    async worktreePrune() {
      if (!repoRoot) return null;
      return exec("git", ["-C", repoRoot, "worktree", "prune"]);
    },
    async listPrs() {
      if (!repo) throw new Error("vcs-github: 缺 vcs.repo");
      const r = await exec("gh", [
        "pr", "list", "--repo", repo, "--state", "all", "--limit", "200",
        "--json", "number,state,isDraft,mergeable,reviewDecision,headRefName,headRefOid,url,statusCheckRollup",
      ]);
      return parsePrList(r.stdout);
    },
    async listWorktrees() {
      if (!repoRoot) return [];
      const r = await exec("git", ["-C", repoRoot, "worktree", "list", "--porcelain"]);
      return parseWorktrees(r.stdout);
    },
    /** MIANYANG-68:主 checkout 当前分支 —— dispatch/wake-dev 拉会话前的守卫用(不在这就不放行)。 */
    async currentBranch() {
      if (!repoRoot) return null;
      const r = await exec("git", ["-C", repoRoot, "rev-parse", "--abbrev-ref", "HEAD"]);
      return String(r?.stdout ?? "").trim() || null;
    },
    async branchFiles(branch) {
      if (!repoRoot || !branch) return [];
      try {
        const r = await exec("git", [
          "-C", repoRoot, "log", "--name-only", "--pretty=format:", `origin/main..${branch}`,
        ]);
        return [...new Set(String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
      } catch {
        return [];
      }
    },
    // MIANYANG-38:spec 卡要展示摘要,读分支上的 spec 文件(截断到 maxBytes,防全文失控)
    async branchFileContent(branch, filePath, maxBytes = 4096) {
      if (!repoRoot || !branch || !filePath) return null;
      try {
        const r = await exec("git", ["-C", repoRoot, "show", `${branch}:${filePath}`]);
        const out = String(r.stdout);
        return out.length > maxBytes ? out.slice(0, maxBytes) : out;
      } catch {
        return null;
      }
    },
  };
}

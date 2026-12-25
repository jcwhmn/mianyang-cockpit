// MIANYANG-23(spec flow-engine-S3-skeleton.md §6):vcs-github 适配器(gh CLI + git,只读)。
import { execFile } from "node:child_process";

function defaultExec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, ...opts },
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

export function createVcs(cfg, deps = {}) {
  const exec = deps.exec ?? defaultExec;
  const repo = cfg.vcs?.repo;
  const repoRoot = cfg.vcs?.repoRoot;
  return {
    kind: "github",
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
  };
}

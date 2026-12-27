---
name: flow-engine-dev
description: mianyang flow-engine 的一张票怎么干（五步开工:取票 / 建分支+移状态 / worktree / 编码 / 建 PR）。当票属于 MIANYANG 项目、且标题是 flow-engine:* 或改动在 D:/code/mianyang/flow-engine 下时使用。触发：「flow-engine 票」「MIANYANG-6x」「boss 动作」「judge/policy/actions」「开工三件套」「五步开工」「新建 action」。
---

# flow-engine 开发 skill（mianyang）

> 规则真相源 = `D:/code/mianyang/AGENTS.md`。本 skill 只给「怎么做」的命令序列；冲突时以 AGENTS.md 为准，并上报。

## 0. 先读三处（不看就写码 = 返工）

1. `D:/code/mianyang/AGENTS.md` §1 五条硬约束、§3 五步开工。
2. 票面：`yz items show MIANYANG-N` —— 回读四样：状态 / 指派 / sprint / 描述里的验收清单 + 预估、计划起止、依赖段 —— 起止未到或依赖票未 Done 的票不取，顺延下一张（2026-12-27 拍板）。
3. `D:/obsidian/projects/mianyang/flow-engine-目标与验证.md` —— 你这张票对应哪个 goal（Gx），验收方式是什么。**你不许自己发明验收标准。**

## 1. 五步开工（照抄；执行序 ①→③→②→④→⑤）

> 用户 2026-12-27 拍板。② 的建分支必须发生在 ③ 的 worktree 里（`yz items branch` 会在当前目录 `fetch+switch`）。

```bash
YZ=C:/Users/Administrator/bin/yz.cmd

# ① 取票（没有指派 → 第一步就把票指派给自己）
node D:/code/yangzhou/script/next-work.mjs --as 老大 --repo jcwhmn/mianyang-cockpit
$YZ items show MIANYANG-N                  # 回读四样（含预估/起止/依赖，未到期不取）
$YZ assign MIANYANG-N 老大            # 未指派才做（老二填 老二）
$YZ items assign MIANYANG-N "V3 FlowEngine"   # 无 sprint 才做

# ③ worktree（主 checkout 恒 main，只读）
cd D:/code/mianyang && git fetch origin main
git worktree add --detach D:/code/mianyang-wt-<N> origin/main
cd D:/code/mianyang-wt-<N>

# ② 建分支 + 移状态（禁 git checkout -b）
$YZ items branch MIANYANG-<N> feat/MIANYANG-<N>-<slug> --base main
$YZ items move MIANYANG-<N> "In Progress"

# ④ 编码（只在 D:/code/mianyang-wt-<N> 里改）

# ⑤ 建 PR（见 §4）
```

自检句：`git branch --show-current` 必须是 `feat/MIANYANG-<N>-<slug>`；`yz items show` 必须显示 In Progress + 指派=自己；票面 `gitRefs` 里有 branch。

## 2. flow-engine 代码地图（改哪里）

| 想做什么 | 改这里 |
|---|---|
| 新增判态（什么情况该出事） | `flow-engine/judge.mjs`（纯函数，输入 snapshot，输出 finding{action,substate,priority,key,detail}） |
| 新增可执行动作 | `flow-engine/actions/<name>.mjs` + 注册 `actions/index.mjs` 的 `ACTION_MAP` + `project.yangzhou.yaml` 的 `policy` |
| 改档位（auto/ask/never） | `project.yangzhou.yaml` → `policy.*`（never 档不许自己加/减，问人） |
| 采集外部状态 | `flow-engine/adapters/*.mjs`（tracker-yz / vcs-github / runner-qa / agent-pi / notify-slack） |
| 会话唤醒/重派 | `flow-engine/actions/wake-dev.mjs`、`actions/session-watch.mjs` |
| 通知出口 | `flow-engine/notify-slack.mjs`、`actions/alert.mjs` |
| CLI | `flow-engine/cli.mjs` |

### 新增一个 action 的完整清单（缺一即无效）
1. `actions/<name>.mjs`：导出函数，签名看邻居；幂等键 `finding.key`；必须给 `revert`（写不出 → 会被降 never）。
2. `actions/index.mjs`：加进 `ACTION_MAP`（**不加 = 静默 no-impl，等于没做**）。
3. `project.yangzhou.yaml`：决定档位（auto/ask/never）。
4. 单测：`actions.<name>.test.mjs` 或并入邻近测试；至少覆盖「正常执行」「幂等重复不重复执行」「失败落 state.failed」。
5. 若涉及 spawn：`windowsHide: true`（硬约束）。

## 3. 验证（交给评审前必须自己的绿）

```bash
cd flow-engine
node --test *.test.mjs                                  # 必须全绿，不许跳过/注释
node main.mjs --dry-run --once --verbose                # 装配自检（零副作用）
node main.mjs --dry-run --once --verbose --only MIANYANG-x   # 只验你关心的票
```
- dry-run 里你的 finding 必须出现且 substate/action 符合预期；**没出现 = 判态条件没命中**，别急着交。
- 改 spawn/计划任务：附「无可见窗口」的验证方法与结果。
- `cli status`/真实 boss 不许你去跑（那是运行态）；用 dry-run 代替。

## 4. 交票（建 PR 即自动进 In Review，不是 Done）

```bash
git add -A && git commit -m "MIANYANG-N: <一句话>" && git push -u origin feat/MIANYANG-<N>-<slug>
git ls-remote origin feat/MIANYANG-<N>-<slug>   # 回读 sha == 本地 HEAD
gh pr create --base main --head feat/MIANYANG-<N>-<slug> --title "MIANYANG-N: <一句话>" --body-file <说明>
$YZ items comment MIANYANG-N "<实现说明/验证/分支/PR 号>"
# 状态不手动改：pr_opened 自动推 In Review;branch_created→In Progress;pr_merged→Done
```
- comment 多行走 API（`yz items comment` 只存首行）：
  ```bash
  curl -X POST http://localhost:8080/api/items/<itemId>/comments \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    --data-binary @/tmp/comment.json    # {"body":"..."}
  ```
- **PR 你建，合并不是你的事**：不合并 PR、不 move Done。
- worktree 保留到 PR 合入后再清（`git worktree remove D:/code/mianyang-wt-<N>`）。

## 5. 禁区

- 不 kill/重启 boss、supervise、QA Runner。
- 不动 `D:/data/mianyang/**` 运行态文件；测试用临时目录。
- 不改 `policy.never`、不改使用手册、不改 Vision/目标台账（那是统筹的文档）。
- 不在主 checkout `D:/code/mianyang` 上开发或切分支。
- 不 `git checkout -b`、不强推、不改他人分支。

## 6. 卡住时

1. 先 `node --test` 看是不是自己的红。
2. 判态没命中 → 用 `--dry-run --verbose --only` 打出 snapshot 段，对照 judge 条件。
3. 仍卡 → 票面 comment 写清「卡在哪、试过什么、需要什么决策」，move 回 `To Do` 并 @统筹，不许静默挂机。
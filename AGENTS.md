# mianyang 项目约定（加严全局 AGENTS.md，不放松）

> 2026-12-27 重写。本文件 = 本仓 agent 的唯一规则入口。与全局 AGENTS.md 冲突时，**本文件更严则从严**；与本文件冲突的旧 handoff 快照一律无效。

## 0. 这是什么项目

`mianyang` = 两部分：`flow-engine`（流水线引擎，Node/ESM，被 `boss` 值班员驱动）与 `mianyang-cockpit`（驾驶舱，Kotlin/Next）。GitHub 仓 `jcwhmn/mianyang-cockpit`，已在 yangzhou 项目 `MIANYANG` 挂载。

**flow-engine 的目标与验收台账**（动代码前必读）：
- `D:/obsidian/projects/mianyang/flow-engine-Vision.md` — 目的、五条原则、非目标、成功判据
- `D:/obsidian/projects/mianyang/flow-engine-目标与验证.md` — G1–G17 目标、缺口映射、票清单、打勾台账
- 使用手册（人看的）：`D:/obsidian/projects/mianyang/使用手册.md`

## 1. 五条硬约束（MUST）

1. **静默运行**：任何进程拉起的子进程一律 `windowsHide: true`；计划任务只能走 `script/stack-up-hidden.vbs`（`wscript //B`），禁止直接在计划任务里跑 `powershell`。**弹窗 = bug**。
2. **不许哑巴失败**：新增 action 必须同时进 `ACTION_MAP`（`actions/index.mjs`）与 `policy`；失败必须落 `state.failed` + 通知/票面痕迹。引擎不允许「判出来但什么都不做」。
3. **不可逆动作永不 auto**：`merge-pr` / `close-wontfix` / `delete-data` / `edit-workflow-doc` / `start-sprint` 保持 `never`；要动先问人。
4. **不碰真实数据**：`D:/data/mianyang/**` 是运行态数据（状态、台账、日志）。开发只用临时目录；测试用 `mkdtemp`。改动运行态文件前先问人。
5. **不重启线上进程**：boss（`main.mjs`）、两个 `supervise`、QA Runner 的启停归人/统筹。开发可以用 `--dry-run --once` 验证，**不许 kill 或重起**它们。

## 2. 工作顺序：立票 → 文档 → 工作

非琐碎改动（新功能、契约变更、行为变更）不许跳步：

1. **立票**（yangzhou，项目 `MIANYANG`）：标题一句话；description = 来源/定位 + 需求目标 + `- [ ]` 验收清单；必带预估；挂在 `V3 FlowEngine` sprint（已开，`yz items show` 回读确认）。
2. **文档先于代码**：口径写进 `D:/obsidian/projects/mianyang/flow-engine-*.md`（机制类）或 `cockpit-*.md`（驾驶舱类）。票写「要什么」，文档写「形状是什么」；不一致先改文档。
3. **工作**：五步开工见 §3（取票 → 建分支 + 移状态 → worktree → 编码 → 建 PR），分支 `feat/MIANYANG-N-slug`，**不直接提交 main**。
4. **收口**：push → `gh pr create` → 票面 comment（实现说明 + 验证结果 + 分支名 + PR 号）。**状态不用手动改**：yangzhou 的 GitHub 集成按工作流规则自动流转（`branch_created`→In Progress、`pr_opened`→In Review、`pr_merged`→Done）。**PR 由执行者建，合并归统筹。** 更新 `.scratch/handoff/CURRENT.md`。

## 3. 五步开工（每张票必走，顺序不可换）

> 用户 2026-12-27 拍板。**执行序 = ① → ③ → ② → ④ → ⑤**：第 2 步的建分支必须发生在第 3 步的 worktree 里，因为 `yz items branch` 会建 GitHub 远端分支并在**当前目录** `fetch + switch`。在主 checkout 上建分支 = 主 checkout 被切走 = 串线（2026-12-26 实锤两次）。

```bash
YZ=C:/Users/Administrator/bin/yz.cmd

# ① 取票（没有指派 → 第一步就把票指派给自己）
node D:/code/yangzhou/script/next-work.mjs --as 老大 --repo jcwhmn/mianyang-cockpit   # 七源扫描
$YZ items show MIANYANG-N                    # 回读四样：状态/指派/sprint/预估+起止+依赖（description 依赖段）——起止未到或依赖票未 Done 的票不取，顺延下一张
$YZ assign MIANYANG-N 老大                   # 未指派才做（老二填 老二）
$YZ items assign MIANYANG-N "V3 FlowEngine"  # 无 sprint 才做

# ③ worktree（必须先于 ②；主 checkout D:/code/mianyang 恒 main 干净）
cd D:/code/mianyang && git fetch origin main
git worktree add --detach D:/code/mianyang-wt-<N> origin/main
cd D:/code/mianyang-wt-<N>

# ② 建分支 + 移状态（在 worktree 里跑；禁 git checkout -b —— 票面 gitRefs 会空）
$YZ items branch MIANYANG-<N> feat/MIANYANG-<N>-<slug> --base main
$YZ items move MIANYANG-<N> "In Progress"    # 建完分支立刻做

# ④ 编码 + 验证（只在 worktree 里改）

# ⑤ 建 PR
git add -A && git commit -m "MIANYANG-N: <一句话>"
git push -u origin feat/MIANYANG-<N>-<slug>
git ls-remote origin feat/MIANYANG-<N>-<slug>   # 回读 sha == 本地 HEAD
gh pr create --base main --head feat/MIANYANG-<N>-<slug> \
  --title "MIANYANG-N: <一句话>" --body-file <PR 说明>
# 状态不用你改：pr_opened 事件自动把票推到 In Review（同理 branch_created→In Progress、pr_merged→Done）
```

自检：`git branch --show-current` = `feat/MIANYANG-<N>-<slug>`；`yz items show` = In Progress + 指派自己 + 票面 gitRefs 非空。

## 4. 验证（声称完成前必须跑）

```bash
cd flow-engine && node --test *.test.mjs      # 全量单测（务必先看红）
cd flow-engine && node main.mjs --dry-run --once --verbose   # 装配自检，零副作用
```
- 改动涉及采集/判态：dry-run 输出里对应票的 substate 必须是你预期的那个。
- 改动涉及 spawn/计划任务：附「无可见窗口」说明（怎么验的）。
- 涉及 cockpit：`GRADLE_USER_HOME=F:\repo\gradle`；`@SpringBootTest` 的 `mianyang.record-dir` 指向临时目录。

## 5. 状态与完成口径

- 状态机：`To Do → In Progress → In Review → Done`（MIANYANG 无 QA/Manual Test 列），**流转由 GitHub 集成驱动，不手工 move**。
- **你交的是 open PR（票面自动进 In Review）**，不是 Done。PR 你建，合并归统筹（`merge-pr` 恒 never）。
- 建了 PR 但票面状态没动 → 先查票面 `gitRefs` 有没有分支/PR（没链上 = 分支不是 `yz items branch` 建的），再上报；**不要手补状态**。
- 票面 comment 模板：
  ```
  实现说明：<改了什么，1-3 条>
  验证：node --test 全绿（N 项）；dry-run 显示 <票> substate=<x>
  分支：feat/MIANYANG-N-slug（已 push）
  PR：#<n>（open，待统筹合并）
  未做/风险：<有就写，没有写「无」>
  ```

## 6. 口径覆盖点

- 实测数字优于源码推断；说「慢/大」必须给出 ms、MB、条数。
- `mianyang.db` 现为 rollback-journal（非 WAL）：ingest 写入时外部读会被锁（实测 >3s）。改库文件状态先问人。
- boss 常驻纪律（2026-12-27 用户改口径）：**允许开机自启，但必须全程静默无窗**；`MianyangStackUp-Boot/Logon` = Ready、`MianyangHealthCheck` = Disabled。若自启失效，只有统筹/用户能手动拉起，agent 不得自行起 boss。
- 旧文里「禁止后台启动 boss / 禁止自启」的说法已作废（那是因为弹窗骚扰，不是因为不要自启）。
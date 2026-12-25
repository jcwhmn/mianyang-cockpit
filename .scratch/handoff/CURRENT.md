# mianyang handoff · 2026-12-25 22:30

> 以下全是 2026-12-25 22:30 时点的事实，之后可能已变。动手前先核对 git/PR/票面状态。

## 本轮做完的（相对上轮 handoff）

1. **auto-model 配置已落盘**：`~/.pi/agent/auto-model-config.json` = `{"chain":["agent-plan","zai","qianfan"],"timeWindows":[]}`（用户拍板）。MIANYANG-18 → Done。
2. **MIANYANG-31 时间线滚轮修复**：立票 → 分支 `fix/MIANYANG-31-timeline-wheel` → PR #39 → squash 合入（origin/main `8bb074b`）。vitest 绿。票已 Done。
3. **MIANYANG-32 handoff-cycle 换届切模型**：立票 → PR #40 → squash 合入（origin/main `42a5c9b`）。该 PR 同时把 `pi-extensions/handoff-cycle/` 基线（原本地-only 提交 84050ea）带入库。票已 Done。
4. **本地 main 已对齐 origin/main**（`42a5c9b`），原 4 个本地-only 提交内容已全部经 squash 上 origin，本地副本 reset 丢弃（reflog 可找回）。
5. yz 认证曾指向 dev(8081) 无权限，已切回 prod(8080)，会话正常。

## 网络备注

`github.com:443` 直连被墙/DNS 污染（20.6.7.17 假 IP），但 **`ssh.github.com:443` TCP 可通**且 SSH key 已注册。推/拉统一用：
`git push ssh://git@ssh.github.com:443/jcwhmn/mianyang-cockpit.git <branch>`；fetch 同理指定 URL。`gh` 走 api.github.com 正常。

## 项目一句话

mianyang = pi 的「记录 + 驾驶舱」。`recorder/` 已废弃（MIANYANG-20，只留档）；cockpit 读 pi session JSONL（`~/.pi/agent/sessions`）→ 每 5s 增量摄取 → `D:/data/mianyang/mianyang.db`。

## 权威文档（先读，别靠本 handoff 转述）

- `D:/code/mianyang/AGENTS.md` —— 立票 → 文档 → 工作；分支/PR/squash；收口
- `D:/obsidian/projects/mianyang/`：`cockpit-设计文档.md`（§3 API 契约）、`cockpit-架构文档.md`、`cockpit-ADR.md`、`pi-extensions-架构.md`（含 auto-model / handoff-cycle 配置契约）
- 扩展运行/配置说明：`pi-extensions/auto-model/README.md`、`pi-extensions/handoff-cycle/README.md`、`pi-extensions/agent-wake/`（未入库）
- 仓：https://github.com/jcwhmn/mianyang-cockpit

## 账本现状（yangzhou 项目 MIANYANG；以票面为准）

- Done：1–13、15、18、20–28、31、32
- In Progress：17 agent-wake（代码 `pi-extensions/agent-wake/` 未跟踪、未安装）
- In Review：19 V2 流程引擎化设计
- To Do：14 QA 编排器、16 Windows toast、29 auto-model 可视化配置（1d，依赖 28 已就绪，先改 cockpit 设计文档 §3）、30 数据过期清理（1d，删除不可逆，先文档 + dry-run + 用户点头；旧 md `source=NULL` 45,904 条 5.3GB 无 JSONL 源，不自动删）
- 29、30 仍在 backlog、未指派、未挂 sprint。

## 未提交 / 未跟踪

- `.scratch/handoff/CURRENT.md`（本文件）、`.scratch/handoff/.resumed`
- `pi-extensions/agent-wake/`（MIANYANG-17，未跟踪）

## 下一步（按优先级）

1. **MIANYANG-17 收口**：agent-wake 提交入库（立票已有 17，走分支 → PR）+ 安装到运行时（settings packages 目前含 `auto-model`、`handoff-cycle`，不含 `agent-wake`）——装运行时前和用户确认。
2. **MIANYANG-29**（可视化配置）：先改 `cockpit-设计文档.md` §3 契约再动代码。
3. **MIANYANG-30**（数据过期清理）：先文档 + dry-run 报数字，删除口径需用户拍板。
4. In Review 的 19 由用户裁决。

## 工作约定

用户中文；立票 → 文档 → 工作；分支 `feat|fix/MIANYANG-N-slug` → PR → squash；实测优先（带数字/条数/ms）；可逆自主，删数据/契约/已发布语义先问；ponytail full；每阶段绿点收口（推票 + 更新本文件）。

## suggested skills

- `handoff` —— 收口更新本文件
- `yangzhou` —— 建票/推进状态/挂 sprint/评论
- `pr` —— 写 PR body

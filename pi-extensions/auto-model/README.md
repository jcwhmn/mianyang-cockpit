# pi-auto-model

进会话自动按时段选 model；限额报错自动换挡并重发（MIANYANG-18）；策略可配置文件覆盖（MIANYANG-28）。

## 策略（默认）

| 时段（本地） | 链 |
|---|---|
| 00:00–08:00 | qianfan（0.2 折）→ z.ai → agent-plan |
| 其余 | z.ai → agent-plan → qianfan（前两个都冷却才轮到） |

- deepseek（按量）**永不自动选**；全链冷却时 notify 提醒手动 `/model deepseek`。
- 工作日 14:00–18:00 用户休息、agent 不跑，不设特殊窗口。

## 配置（MIANYANG-28）

不建文件 = 上面默认行为。配置文件 `~/.pi/agent/auto-model-config.json`（`AUTO_MODEL_CONFIG_FILE` 改路径），每次选型（session_start / 限额换挡）现读，改完下一次选型生效。

| 字段 | 默认 | 说明 |
|---|---|---|
| `chain` | `["zai","agent-plan","qianfan"]` | 默认候选链（provider 登录名顺序） |
| `timeWindows` | `[{from:0,to:8,chain:["qianfan","zai","agent-plan"]}]` | 本地小时 `[from,to)` 覆盖链；`[]` = 取消时段分链 |
| `models` | zai / agent-plan / qianfan 各自的 model id | 按 provider 覆盖 model id（部分覆盖，其余沿用默认） |
| `cooldownMs` | `18000000`（5h） | 限额冷却时长 |
| `cooldownEscalatedMs` | `86400000`（24h） | 冷却中再犯的升级时长 |
| `neverAutoSelect` | `["deepseek"]` | 永不自动选的 provider（从链过滤；这些 provider 限额后不自动换挡） |

示例：全天先用完 agent-plan 额度，用完再切 z.ai：

```json
{"chain":["agent-plan","zai","qianfan"],"timeWindows":[]}
```

- 省略字段 = 用默认；整份非法（坏 JSON / 类型错 / 窗口 `to<=from`）= 回退默认并 notify 警告一次，不崩。

## 限额机制

- run 结束时最后一条 provider HTTP 状态为 429/402 → 判定限额失败（内部重试成功则以 2xx 收尾，不误判）。
- 该套餐冷却 5h；冷却中再犯升到 24h。状态持久化 `~/.pi/agent/auto-model-state.json`，重启不丢（`AUTO_MODEL_STATE_FILE` 可改）。
- 切到下一档后自动重发刚才那条用户消息；内容含图片或形状未知则不重发，只提示。
- 用户手动 `/model` 后本会话停用自动选型（扩展自己的切换不会触发）。

## 启用

```bash
pi install D:/code/mianyang/pi-extensions/auto-model
```

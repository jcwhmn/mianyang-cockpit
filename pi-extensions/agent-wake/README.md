# pi-agent-wake

跨会话唤醒：会话 A 完成工作后唤醒空闲的会话 B；B 醒来后自行决定做什么。第一步只做唤醒，**不携带任务指令**（MIANYANG-17）。

机制一般化自 `qa-handoff` 的 `qa-wake.ts`（已存档）：信号从固定 QA 文件改为按会话名一人一份。

## 工作方式

- 有名字的会话（`pi --name B`；名字经 `/new`/`/fork` 继承）监听自己的信号文件 `E:/handoff/<名字>.wake`。
- 唤醒：`wake` 工具、`/wake <名字>` 命令，或任意 shell `echo > E:/handoff/b.wake`。写自己的名字会被拒绝。
- 非空文件 = 待唤醒。空闲时注入一条纯唤醒消息（无指令）；忙不打断，等下次空闲；每个信号版本只醒一次。
- 唤醒 run settle 后自动清空文件（期间新信号到达则不丢）。
- 启动 20s 后补查一次关闭期间写入的信号。

无名字的会话保持惰性，只能唤醒别人，不会被唤醒。

## 启用

```bash
pi install D:/code/mianyang/pi-extensions/agent-wake
```

## 注意

- Windows 目录 `fs.watch` 会崩进程（libuv 断言），故 watch 文件本身；清空文件而非删除，watch 目标永不消失。
- `Type` 需从 `typebox` 导入（pi 1.11 起 `@earendil-works/pi-ai` 不再导出它）。

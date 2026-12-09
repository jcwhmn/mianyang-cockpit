# mianyang 项目约定(加严全局 AGENTS.md,不放松)

## 工作顺序:立票 → 文档 → 工作(2026-12-10 用户拍板)

任何非琐碎改动(新功能、契约变更、性能返工)都按这个顺序走,不许跳步:

1. **立票**(yangzhou,项目 `MIANYANG`):标题一句话;description 必须多行分段 = 定位/来源 + 需求目标 + `- [ ]` 验收清单;必带 `estimateValue`+`estimateUnit`;`yz assign MIANYANG-N me` → `yz items move MIANYANG-N "In Progress"`;开工必须挂 sprint 并设预计起止。
   例:`C:/Users/Administrator/bin/yz.cmd items show MIANYANG-12`。
2. **文档**:动代码前先把口径写进权威文档(`D:/obsidian/projects/mianyang/`)。契约/API 形状 → `cockpit-设计文档.md` §3;架构边界 → `cockpit-架构文档.md` / ADR;流程门禁 → `cockpit-开发流程.md`。票里写的是「要什么」,文档写的是「形状是什么」——两者不一致时先改文档。
3. **工作**:分支 `feat|fix/MIANYANG-N-slug` → PR → squash 合入。**不直接提交 main**。验证 = 测试绿 + 用 `D:/data/mianyang` 真实数据实测(带数字)。

收口:状态推 yangzhou + 更新 `.scratch/handoff/CURRENT.md`。

## 口径覆盖点

- 实测数字优于源码推断;说「慢/大」必须给出 MB、ms、条数。
- `mianyang.db` 现为 rollback-journal(非 WAL):ingest 写入时外部读会被锁(实测 >3s)。改库文件状态先问人。
- 测试:`GRADLE_USER_HOME=F:\repo\gradle`;`@SpringBootTest` 的 `mianyang.record-dir` 必须指向临时目录。
# mianyang

pi 的「记录 + 驾驶舱」。

- [`recorder/`](recorder/) — pi extension 记录器(v0.4):把 pi 会话记录为 `D:/data/mianyang/<project>/` 下的结构化 md(overview/detail 两层 + sys/wire 旁挂)。装卸与配置见 [recorder/README.md](recorder/README.md)。
- `mianyang-cockpit/`(未开工)— 记录的 web 驾驶舱:Spring Boot 4 + Kotlin 多模块后端(唯一写者,WatchService 摄取)+ Next.js 15 / MUI 前端(只读)+ sqlite。需求与架构细化中,规格见 PRD:`D:/obsidian/projects/mianyang/PRD-记录与监控.md`。

注意:本仓库只含代码。会话记录数据(DB、记录 md)全部留在本机,不入库。

# ADR 0011：实验室台账数据归属

- 状态：已接受
- 日期：2026-12-01
- 相关：[实验室插件设计](../LAB_PLUGIN_DESIGN.md)、[统一适配路线图](../DSH_ADAPTATION_ROADMAP.md)

## 背景

实验室管理草案提出 `lab-data.json / SQLite`，并建议未来独立 `lab-pilot/` 仓库。当前 Rust EAA CLI 是本机结构化数据的唯一写入入口，拥有文件锁、原子写和临时目录测试。若插件或 Electron 直接写台账，会产生第二写者和迁移风险。

## 决策

1. `eaa-lab` 是官方形态 bundle，只声明 MCP 客户端与插件契约；插件包不持有台账或学生个人信息。
2. 实验室台账由 Rust EAA CLI 扩展命令承接，使用独立数据文件，不混入学生事件模型。
3. 沿用 `storage.rs` 的共享/排他锁与 `atomic_write_json()`，写入先落临时文件再替换；损坏数据必须显式报错，不得静默覆盖。
4. 数据模型覆盖 Building → Floor → Room → Unit → Layer → Item，以及 Experiment、Source 和标准库引用；尺寸、来源、置信度和待复核状态必须持久化。
5. Electron 宿主和 dsh 都通过受权限控制的 MCP 工具访问数据，写操作必须教师确认。
6. 页面留在宿主 `/lab`，工具通过 `vendor/eaa-lab` 接入 sdk/web profile。未来可把 `vendor/eaa-lab` 抽成独立仓库，但数据写入协议保持不变。

## 补充（2026-12-05）

- 台账之外多了两样不由 Rust 持有的东西，都不写 `lab.json`，单一写者的约定不变：实验室管理总开关 `general.labEnabled`
  （主进程在每次 `lab:*` 读写前检查），以及实验申请流程数据 `<数据目录>/lab/applications.json`（主进程原子写）。
  取舍见 [ADR 0013](0013-lab-applications-and-relay-login.md)。

## 后果

- 实验室 MVP 需要同时修改 Rust CLI、宿主工具桥和插件 bundle，但边界清晰、可逐层测试。
- 标准库、SDS 和课程实验目录需要来源与版本；未收录项明确标注，不由 AI 编造安全信息。
- 独立项目化可以后置，不能先于数据契约和写入权收口。

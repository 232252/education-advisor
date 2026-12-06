# 设计方案与实施计划（归档索引）

> 本目录是**历史设计与实施计划**的存档：撰写于 2026-09，用于在当时的工作区上
> 对齐方案。方案对应的功能**绝大多数已经落地**，但文档正文仍保留撰写时点的
> 代码事实（含当时的 `file:line`），**不要当作当前实现说明读**——现状请看
> [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md)、[`docs/features/`](../features/)
> 与 [`docs/QUALITY_LOOP.md`](../QUALITY_LOOP.md)。
>
> 本页（2026-11-28 复核）给出每份计划的实际落地状态与可验证证据。

| 计划文档 | 日期 | 性质 | 现状 | 证据 |
| --- | --- | --- | --- | --- |
| [channel-architecture-implementation](./2026-09-12-channel-architecture-implementation.md) | 2026-09-12 | 实施计划（统一接口 + 连接中心 UI 布局，含 M0–M3 里程碑） | **已落地** | `src/main/services/channels/{bridge,runtime,adapters}/` + `manager.ts`；M0「abort 来源隔离」已实装：`AgentRunSource` 贯穿 `execution.ts` 的 `setActiveRunSource` / `runningAgents`，abort 按来源判定 |
| [class-grades-analytics-mvp](./2026-09-12-class-grades-analytics-mvp.md) | 2026-09-12 | MVP 定稿（班级成绩入口 + 分析） | **已落地** | `src/renderer/pages/Classes/components/ClassGradesTab.tsx` 及 academics 对比/总览链路 |
| [connection-center-ui-implementation](./2026-09-13-connection-center-ui-implementation.md) | 2026-09-13 | UI 实施计划（侧边栏快捷面板 + 设置页连接卡片墙） | **已落地** | `src/renderer/components/connection-center/{ConnectionCenter,ConnectionCenterPanel}.tsx` + 设置页连接区 |
| [connection-center-more-channels](./2026-09-14-connection-center-more-channels.md) | 2026-09-14 | 设计 + 实现进度（对齐全量频道目录） | **已落地** | `channels/adapters/` 下 feishu / dingtalk / wecom / weixin / qq / yuanbao / xiaoyi 等 14 个适配器均在仓库中；尚未实现的目录项按 `channels/catalog.ts` 的占位 manifest 呈现为“敬请期待”。Sprint 4（元宝 / 小艺完整客户端、共享 ACL·防抖·退避层）于 2026-11-28 由 `feat/connection-center-more-channels` 合入主线，随后在 batch 198–202 完成加固（新行为默认关闭、访问控制 fail-closed、长连接关停语义） |
| [plan-sprint4-qwenpaw-parity](./plan-sprint4-qwenpaw-parity.md) | 2026-09-15 | 实现进度矩阵（统一层 + 元宝 / 小艺） | **已落地（加固后口径有调整）** | 正文是合并前的实现进度；合并后默认值有变的项见该文档顶部状态横幅（表情提示、小艺备份链路改为显式开启；ACL 模式改下拉且非法值 fail-closed）。配套矩阵：[feishu-parity-matrix](./feishu-parity-matrix.md)、[weixin-qq-parity-matrix](./weixin-qq-parity-matrix.md) |
| [domestic-connection-center](./2026-09-14-domestic-connection-center.md) | 2026-09-14 | 设计与分阶段计划（QQ / 微信扫码） | **已落地** | `channels/adapters/qq/`、`channels/adapters/weixin/`（含扫码登录 `channels/login/` 与媒体 AES 链路） |
| [connectors-lab-hardening](./2026-12-04-connectors-lab-hardening.md) | 2026-12-04 | 实施计划（连接器 6 项 + 实验室 7 项缺陷修复与能力接线） | **待实施** | 基线 `origin/main`（#72 + 3.3.7-beta.16）；见该文档 §6 待确认决策点 |
| [lab-switch-relay-login](./2026-12-05-lab-switch-relay-login.md) | 2026-12-05 | 实施计划（实验室总开关 + 一次性实验申请链接 + 中继账号登录与扫码直连） | **待实施** | 基线 `origin/main` = `954e3b57`（#73 + 3.3.7-beta.17）；调研结论见 [relay-p2p-options](../research/2026-12-05-relay-p2p-options.md)，不在本轮范围的事项见该文档 §10 |
| [mobile-compact-layout](./2026-12-06-mobile-compact-layout.md) | 2026-12-06 | 实施计划（手机紧凑布局 + AI 权限补齐 + 中继入口页手机适配，三个互不叠放的 PR） | **待合并** | 基线 `origin/main` = `88d00ab9`（#77 + 3.3.7-beta.19）；按用户要求只开 PR、不合并、不部署中继；调研与真机清单见 [调研报告](../research/2026-12-06-remote-access-mobile-usability.md)，取舍见 [ADR 0015](../decisions/0015-mobile-compact-layout.md) |

## 复核约定

- 「已落地」= 该计划描述的结构/入口在仓库中存在且被装配（有对应目录与引用），
  不等于「每个细节都按文档原样实现」——实施过程中有大量后续修复轮次
  （见 `docs/QUALITY_LOOP.md` 轮次日志），行为以代码与测试为准。
- 需要新方案时**新建**计划文档并通过本页索引登记，不要改写历史计划正文：
  历史正文是当时决策的依据，改写会破坏追溯性。

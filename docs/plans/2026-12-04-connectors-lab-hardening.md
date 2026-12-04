# 连接器与实验室功能完善计划

- 日期：2026-12-04
- 性质：实施计划（缺陷修复 + 已实现能力接线，非新架构）
- 基线：`origin/main` = `e80d2e44`（连接中心登录会话托管修复 + 远程访问入口改造 #72）+ `65287f5b`（release 3.3.7-beta.16）
- 关联文档：[实验室插件设计](../LAB_PLUGIN_DESIGN.md)、[ADR 0011 实验室数据归属](../decisions/0011-lab-data-ownership.md)、[连接中心更多渠道](./2026-09-14-connection-center-more-channels.md)

---

## 0. 结论

两块功能的**后端能力基本齐备，缺的是渲染层接线与错误处理**。因此本轮不做架构改动，只做：

1. 把已经实现但从未被调用的能力接上 UI（连接器：渠道目录、手动连接/断开；实验室：撤销、导出、变更历史）。
2. 修掉已确认的缺陷（扫码后状态陈旧、限制文案兜底把 key 原文显示给用户、`applyImport` 无 catch 等）。
3. 补齐对应的 IPC 契约、访问策略、preload、i18n 与测试。

**不做**：新的渠道适配器、AI 解析、平面/立体可视化、标准库、采购清单（M2/M3 范围）。

---

## 1. 事实基线与前置条件

### 1.1 分支基线（必须）

本地 `main`（`e0183872`）落后 `origin/main` 2 个提交，且这 2 个提交**已经重构了连接中心**：

```
M src/renderer/components/connection-center/ConnectionCenter.tsx
M src/renderer/components/connection-center/ConnectionCenterPanel.tsx
A src/renderer/components/connection-center/DshImFrame.tsx
A src/renderer/components/connection-center/RemoteAccessCenter.tsx
A src/renderer/components/connection-center/RemoteAccessPanel.tsx
M src/renderer/pages/Settings/channels/ChannelsSection.tsx
M src/main/ipc/settings-handlers.ts
M src/renderer/i18n/{zh,en}.json
... 共 46 个文件
```

**结论：必须从 `origin/main` 开分支，不能基于本地 `main`。**

### 1.2 工作区已有无关改动（不得混入 PR）

```
M package.json / package-lock.json      （版本号，已与 origin/main 一致）
M resources/ea-remote/ea-remote.exe
M scripts/nsis/installer.nsh
M tests/main/nsis-upgrade.test.ts
?? scripts/nsis/extract-with-progress.nsh
```

开分支前需 `git stash push` 这些路径（或用 `git checkout -b <branch> origin/main` 后确认 `git status` 只含本轮改动）。

### 1.3 门禁清单

| 命令 | 作用 | 本轮关注点 |
| --- | --- | --- |
| `npm run typecheck` | TS 类型 | 新增 IPC 常量漏分类会在此失败（`satisfies`） |
| `npm run lint` | biome | — |
| `npm run test` | vitest 全量 | 新增/修改的测试 |
| `npm run ipc:contract` | IPC 静态契约 | C/H/P/A 四处必须同步 |
| `npm run doc:check` | 文档同源统计 | 新增 IPC 通道后需 `npm run doc:stats` 回写 `docs/ARCHITECTURE.md` |
| `cargo test --offline --test lab_cli_tests` | Rust 台账 | 若改 `lab.rs` 必跑（当前 8/8 通过） |

### 1.4 新增 IPC 通道的固定动作（每通道 5 处 + 2 处校验）

1. `src/shared/ipc-channels.ts` — 常量
2. `src/main/ipc/access-policy.ts` — `CHANNEL_ACCESS_POLICY` 分类（漏了 typecheck 直接失败）
3. `src/main/ipc/<domain>-handlers.ts` — handler
4. `src/main/preload/api/<domain>.ts` — preload 方法
5. `src/shared/api/<domain>.ts` — 类型契约
6. `tests/main/<domain>-ipc-contract.test.ts` — 契约测试
7. `npm run doc:stats` — 回写架构文档统计块

---

## 2. 连接器（连接中心）

### 现状结构（origin/main）

- 聊天渠道登录**全部**由官方 dsh-im 插件接管（`DshImFrame` 同源 iframe，设置页与侧栏弹窗共用）。
- 本进程只保留「插件没有的本机渠道」配置卡（`LocalChannelCards`：MQTT / 元宝 / 小艺 / Mattermost 等）。
- `isDshImChannel()` 阻止本进程对 14 个聊天渠道二次连接。

### C1 渠道目录能力完全闲置（P1，功能缺口）

**事实**：`src/shared/channel-catalog.ts` 导出的 5 个纯函数在 `src/` 内**零调用方**，只有测试用：

```
resolveCatalogStatus / resolveCatalogGroup / filterCatalogManifests
groupCatalogManifests / pickPrimaryChannelIds
```

`src/renderer/i18n/{zh,en}.json` 里 9 个 `connectionCenter.more.group.*` 分组键（国内企业/国内个人/国内助手/邮件/物联网/语音/海外/不可用）**没有任何组件引用**。

`buildQwenpawPendingManifests` 注册的 5 个占位渠道（sip / voice / imessage / azure-bot / onebot）被 `LocalChannelCards.isLocalConfigurableChannel()` 过滤掉，**UI 完全不可见**——用户无法知道「为什么没有 SIP / iMessage」。

**改法**：新增 `src/renderer/pages/Settings/channels/ChannelCatalogDrawer.tsx`

- 入口：设置页连接中心 `LocalChannelCards` 下方加「更多渠道」按钮。
- 数据源：`channels.list()` 全量（含占位 manifest），经 `groupCatalogManifests` 分组、`filterCatalogManifests` 搜索、`resolveCatalogStatus` 定状态。
- 展示：只读目录。`enabled` → 「去配置」（滚动到对应卡片）；`comingSoon` / `later` → 「敬请期待」；`unsupported` → 显示 `unsupportedReason`。
- 海外组 / 不可用组按 `collapsedByDefault` 默认折叠。
- **不新增任何连接能力**，纯信息展示，风险低。

**涉及文件**：新增 `ChannelCatalogDrawer.tsx`；改 `ChannelsSection.tsx`（挂入口）；i18n 补 `settings.channels.more.*` 键（zh/en 同步）。

**验收**：占位渠道在 UI 可见且状态文案正确；`channel-catalog.ts` 5 个函数有真实调用方。

### C2 没有手动连接 / 断开 / 重试入口（P1）

**事实**：`channels:start` / `channels:stop` IPC 与 preload 方法（`src/main/preload/api/channels.ts`）都存在，但渲染层**零调用**（`git grep 'channels\.(start|stop)('` 在 `src/renderer` 无匹配）。用户只能靠 enabled 开关（经 `settings:set` → `reconnectChannel()`）间接触发，连接失败后没有「重试」按钮。

**改法**：`ChannelCard` 增加动作区

- `connected` → 「断开」；`error` / `not-configured`(已配置) → 「重试」；`disabled` → 提示先启用。
- 调用 `getAPI().channels.start(id)` / `stop(id)`，按钮带 loading，失败 toast。
- **权限门控**：`channels:start/stop/test` 在 `access-policy.ts` 中是 `host-admin`。远程角色（teacher/readonly）会被网关拒绝。必须按既有模式门控：`!isWebUiRuntime() || hasWebUiCapability('host-admin')`，无权限时隐藏按钮（参考 `SettingsPage.tsx:65`、`WebUiSection.tsx:68`）。
- 同理：`ChannelConfigPanel` 的「测试连接」目前**没有**门控，远程 teacher 点击会拿到权限错误——一并修。

**涉及文件**：`ChannelCard.tsx`、`ChannelConfigPanel.tsx`、`LocalChannelCards.tsx`（传权限位）；i18n 补 `settings.channels.connect/disconnect/retry` 键。

**验收**：桌面可手动连接/断开/重试；远程无 host-admin 时按钮不出现；失败有明确提示。

### C3 扫码 / 保存后 `configured` 状态陈旧（P0，真实 Bug）

**事实**：

```tsx
// ChannelConfigPanel.tsx:64
<ChannelQrLogin
  channelId={channelId}
  onConfirmed={() => {
    // 凭证已写入;提示用户可测试/启用   ← 空实现
  }}
/>
```

`LocalChannelCards` 的 `channels.list()` **只在 mount 时调用一次**（`useEffect(..., [])`），之后只累积 `onStatusUpdate` 事件。扫码登录成功后凭证已写入 keystore，但 `info.configured` 仍是 `false`，导致「测试连接」按钮（`disabled={!info.configured}`）**永久禁用**，用户扫码后无法验证。

**改法**：

- `ChannelConfigPanel` 的 `onConfirmed` 改为触发父级刷新回调。
- `LocalChannelCards` 暴露 `refresh()`（重新 `channels.list()`），在 `onConfirmed` 与 `SchemaForm` 保存后调用。
- 刷新期间不闪屏（保留旧 rows，仅替换）。

**涉及文件**：`ChannelConfigPanel.tsx`、`LocalChannelCards.tsx`。

**验收**：扫码成功后「测试连接」立即可点；保存必填项后同样生效。

### C4 限制文案兜底把 i18n key 原文显示给用户（P0，真实 Bug）

**事实**：`ChannelLimitationBanner.limitationText()` 用 switch 硬编码 10 个 key，`default: return t(key, key)`——未登记的 `limitationBannerKey` 会把 `channels.xxx.limitation` 这类**键名原文**直接渲染给用户。

先核对所有 manifest 实际声明的 `limitationBannerKey`，缺哪些补哪些；并把 `default` 改为「无已知限制」类中性文案（或返回 `null` 不渲染横幅）。

**涉及文件**：`ChannelLimitationBanner.tsx`；`tests/main/channels/domestic-limitation-copy.test.ts`（扩充覆盖全部 manifest key）。

**验收**：任一 manifest 的 `limitationBannerKey` 都不会把 key 原文渲染到界面。

### C5 `manager.test()` 缺 dsh-im 跳过（P2）

**事实**：`ChannelManager.start()` 对 `isDshImChannel(id)` 直接 skip，`test()` 没有——但 dsh-im 渠道在 `LocalChannelCards` 已被过滤，UI 调不到。属于防御性缺口（WebUI 直连 IPC 时可能触发）。

**改法**：`test()` 开头加同样的 skip，返回 `{ ok: false, message: '聊天接入由 dsh-im 插件负责' }`。

**涉及文件**：`manager.ts`；`tests/main/channels/manager-contract.test.ts` 补一条。

### C6 两套目录状态判定易漂移（P2）

**事实**：`resolveCatalogStatus()`（catalog 侧）与 `isLocalConfigurableChannel()`（UI 侧）各自判定 `comingSoon` / `later` / `unsupported`，规则重复。

**改法**：`isLocalConfigurableChannel` 改为调用 `resolveCatalogStatus(manifest) === 'enabled'`。单一规则，测试已有覆盖。

**涉及文件**：`LocalChannelCards.tsx`。

---

## 3. 实验室（Lab / eaa-lab）

### 现状结构

Rust `eaa` CLI 是台账**唯一写入者**（ADR 0011）。IPC 7 个通道：`init` / `get` / `upsert-item` / `item-delete` / `check-experiment` / `import-preview` / `import-apply`。

### L1 撤销（undo）在 UI 完全不可用（P0，M1 验收未达标）

**事实**：`docs/LAB_PLUGIN_DESIGN.md` §8 M1 验收明确要求「Rust 台账 CRUD、导入预览/应用、**撤销**、并发与损坏输入测试」。Rust 侧 `lab undo --change-id` 已实现且有测试（`lab_cli_tests` 8/8 通过），但 **IPC 常量、access-policy、preload、shared API、UI 全部缺失**——教师误删器材后只能改 JSON。

**Rust 侧语义（必须严格遵守，否则 UI 会做出错误假设）**：

```rust
// core/eaa-cli/src/lab.rs:912-935
if data.changes[index].undone_by.is_some()  → Err("该变更已撤销")
if data.changes[index].kind == "undo"      → Err("不能再次撤销 undo 记录")
if index != last_active                    → Err("只能撤销最近一次未撤销变更")
// last_active = rposition(undone_by.is_none())
// 返回 {"status":"undone","changeId":<新id>,"undoneChangeId":<目标id>,"revision":N}
// 被撤销的 change 标记 undoneBy = 新id；undo 本身也作为一条 change 追加（审计不删）
```

**改法**：

1. 新增 IPC 通道 `lab:undo`（`business-write`），参数 `{ changeId, confirmed: true }`，handler 内 `validateId` + `requireConfirmed`，调 `['undo', '--change-id', id, '--operator', 'teacher']`。
2. `LabAPI` 增 `undo`，返回 `LabUndoResult { status:'undone'; changeId; undoneChangeId; revision }`。
3. UI：**只对「最后一条 `undoneBy` 为空且 `kind !== 'undo'`」的记录**显示撤销按钮，其余显示禁用态 + 说明文案（「只能撤销最近一次变更」）。撤销前走 `ConfirmDialog` 二次确认。

**验收**：撤销后 revision +1、审计链保留、被撤销记录显示「已撤销」；对旧记录点撤销会被 Rust 拒绝且 UI 已提前禁用。

### L2 变更历史 UI 缺失 + payload 膨胀（P0）

**事实**：

- `LabPage` 加载了 `data.changes`（`LabData.changes: unknown[]`）但**从不展示**。
- 更严重：每条 `Change` 的 `before` / `after` 是**完整台账快照**（`snapshot()` 只清空 `changes` 与 `revision`，其余全量保留）。`lab get --kind all` 返回整个 `changes` 数组 → **payload = 2 × 变更次数 × 完整台账体积**，随使用线性膨胀。渲染层 `setData` 会把全部快照常驻内存。

**方案对比**：

| 方案 | 做法 | 优点 | 缺点 |
| --- | --- | --- | --- |
| **A（推荐）** | Rust 新增 `lab changes --limit N`，只返回元信息（id/kind/operator/timestamp/baseRevision/resultRevision/undoneBy），不返回 `before`/`after` | 根治传输与内存膨胀 | 需改 Rust + 补测试 |
| B | 宿主 handler 拿到全量后裁剪 `before`/`after` | 不动 Rust | 进程间仍传输全量，只省渲染层内存 |
| C | 不动，UI 只渲染需要的字段 | 零风险 | 膨胀问题保留 |

**改法（按 A）**：

1. `core/eaa-cli/src/lab.rs` 新增 `Changes { limit: Option<usize> }` 子命令，输出 `[{id, kind, operator, timestamp, baseRevision, resultRevision, undoneBy}]`（倒序，最多 `limit`，默认 50）。
2. 新增 IPC 通道 `lab:changes`（`public-read`）。
3. `LabData.changes` 类型从 `unknown[]` 收敛为 `LabChangeSummary[]`（`before`/`after` 标记为可选且 UI 不读）。
4. 新增 `src/renderer/pages/Lab/HistoryPanel.tsx`：时间倒序列表，操作类型（新增/修改/删除/导入/撤销）、操作人、时间、版本区间；最后一条可撤销记录带「撤销」按钮。

**验收**：`lab get` 返回体不再随历史线性膨胀；历史面板可用；撤销入口在此。

### L3 导出（export）不可用（P1）

**事实**：Rust `lab export --file <相对路径>` 已实现，但无 IPC / UI。设计文档 §6 把导出列在「高级面板」。

**约束**：`export --file` **只接受 `EAA_DATA_DIR` 下的相对路径，绝对路径与 `..` 被拒**。因此 UI 导出到用户选定位置必须走「暂存 + 复制」：

1. 桌面：handler 在 `dataDir/lab-exports/<uuid>.json` 暂存 → `lab export --file lab-exports/<uuid>.json` → `fsp.copyFile` 到用户通过 `pickFile`/`saveFile` 选定的目标路径 → `finally` 清理暂存。
2. WebUI：不能弹主机对话框。走受控下载——暂存后用 `getDownloadService()` 的 `create` / `resolveDestination` / `finalize` / `cancel` 流程，引用前缀 `download:`（与既有 WebUI 文件平面一致）。
3. 新增 IPC 通道 `lab:export`（`business-write`，导出属于外发数据）。

**验收**：桌面导出到任意绝对路径成功；WebUI 走受控下载；暂存文件不残留。

### L4 缺口清单只有数量徽标（P2）

**事实**：`UnitPanel` 只显示 `待补 {n} 项` 徽标，不列出 `missingFields` 具体内容，教师不知道要补什么。

**改法**：徽标可展开，列出字段名（映射到中文标签，未知字段原样显示）。纯展示，无 IPC。

### L5 错误处理缺口（P1）

| 位置 | 问题 | 改法 |
| --- | --- | --- |
| `LabPage.applyImport`（:223-242） | 只有 `try/finally`，**无 catch**；`importApply` 失败时错误不会冒泡到 `ImportPanel` 的 catch（handler 抛错会被 `handleIpc` 包装），用户看不到原因 | 补 `catch` → `toast.error` + 重新抛出 |
| `LabPage.previewImport`（:207） | `if (busy) throw new Error(t('common.loading', '加载中...'))`——把「正在加载」当错误文案 | 改用 `page.lab.busy` 类文案，或直接静默 return |
| `ImportPanel`（:20, :50） | `fileName` 是子组件本地 state，`onClear` 后不清除，重新预览会显示旧文件名 | 由父组件持有 `fileName`，`onClear` 一并清空 |
| `UnitPanel`（:54） | 「新增器材」`disabled={!selected \|\| busy}`，未校验 `selected.layers.length === 0`；此时 Rust `item_mutation()` 必报错「unit {id} 无 layer」 | 无 layer 时禁用按钮 + 提示「请先导入含分层的柜体」 |

### L6 搜索不跨房间（P2）

**事实**：`LabNavigator` 按「房间名或房间内器材名/规格」过滤房间，`UnitPanel` 只在**当前选中柜体**内过滤。搜到器材后仍需逐个房间点进去找。

**改法**：搜索词非空时，在 `UnitPanel` 上方显示全局命中列表（跨房间 / 跨柜体），每条显示「房间 › 柜体 › 层 › 器材」，点击跳转并选中对应柜体。纯前端，`data` 已在内存。

### L7 `unit-upsert` 本轮不接线（决策）

Rust `lab unit-upsert`（创建/替换完整柜体含分层）已实现但无 IPC。**建议本轮不做**：设计文档 M1 的 UI 验收是「房间/柜体/器材、缺口、实验核对、确认入库」，柜体结构创建由 JSON 导入覆盖；接线 `unit-upsert` 需要一套柜体/分层表单 UI，属于 M2 可视化范围。

---

## 4. 实施顺序与提交划分

建议**两个独立 PR**（连接器与实验室零交集，符合仓库「PR 保持 scoped、diff 小」的约定）：

### PR A：`fix(connection-center): 渠道目录接线 + 手动连接控制 + 状态刷新`

| 步骤 | 内容 | 提交 |
| --- | --- | --- |
| A1 | C3 扫码/保存后刷新 `configured` | `fix(connection-center): refresh channel list after QR login and config save` |
| A2 | C4 限制文案兜底 | `fix(connection-center): never render raw i18n key in limitation banner` |
| A3 | C5 `manager.test()` dsh-im skip | `fix(channels): skip dsh-im channels in test()` |
| A4 | C6 统一目录状态判定 | `refactor(channels): derive local-configurable from resolveCatalogStatus` |
| A5 | C2 手动连接/断开/重试 + host-admin 门控 | `feat(connection-center): manual connect/disconnect/retry with host-admin gating` |
| A6 | C1 更多渠道目录 Drawer | `feat(connection-center): surface full channel catalog drawer` |

### PR B：`feat(lab): 变更历史、撤销与导出`

| 步骤 | 内容 | 提交 |
| --- | --- | --- |
| B1 | Rust `lab changes` 元信息子命令 + 测试 | `feat(eaa-cli): add lab changes metadata subcommand` |
| B2 | `lab:changes` / `lab:undo` / `lab:export` 三通道全链路（常量/策略/handler/preload/shared/契约测试） | `feat(lab): wire changes, undo and export IPC channels` |
| B3 | `HistoryPanel` + 撤销入口 + 导出入口 | `feat(lab): add change history panel with undo and export` |
| B4 | L4 缺口清单展开、L5 错误处理、L6 全局搜索 | `fix(lab): surface missing fields, harden error handling, add cross-room search` |

---

## 5. 风险与缓解

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 基于本地 `main` 开发 | 与 origin/main 的连接中心重构冲突 | 强制 `git checkout -b <branch> origin/main` |
| 工作区无关改动混入 | PR diff 污染 | 开分支前 stash；`git status` 复核 |
| 新增 IPC 通道漏登记 access-policy | typecheck 失败（`satisfies` 兜住） | 按 §1.4 七步清单逐项核对 |
| `lab:export` 暂存文件残留 | 用户数据目录堆积 | `try/finally` + `fsp.rm(..., {force:true})`；补测试断言清理 |
| WebUI 角色越权 | 远程可触发 host-admin 写操作 | 渲染层按 `hasWebUiCapability('host-admin')` 隐藏；网关仍是最终防线 |
| Rust 改动影响现有 8 个测试 | 回归 | 改 `lab.rs` 后必跑 `cargo test --offline --test lab_cli_tests` |
| 撤销语义误用（撤销旧记录） | Rust 拒绝、UI 困惑 | UI 提前禁用 + 说明文案；handler 透传 Rust 错误 |

---

## 6. 待确认决策点

1. **PR 拆分**：两个独立 PR（推荐）还是合并为一个？
2. **L2 变更历史数据源**：方案 A（改 Rust，根治膨胀，推荐）/ B（宿主裁剪）/ C（不动）。
3. **L3 导出**：本轮做（需处理 WebUI 受控下载）还是推迟到 M2？
4. **L7 `unit-upsert`**：确认本轮不接线。
5. **C1 更多渠道目录 Drawer**：本轮做（范围最大的连接器项），还是先只做 C2–C6 的缺陷修复？

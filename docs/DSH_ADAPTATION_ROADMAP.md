# 教育参谋 DSH 三阶段架构适配路线图

- 状态：W1/W2/W3 实现、本地验收与 Windows/macOS/Linux 三平台远端 CI 均已完成
- 日期：2026-12-01
- 决策：[ADR 0012：Electron 外壳、进程内 Host 与同源 Web 数据面](./decisions/0012-electron-shell-in-process-host-same-origin-web.md)
- 验收清单：[WebUI 功能矩阵](./WEBUI_FEATURE_MATRIX.md)
- 相关：[架构总述](./ARCHITECTURE.md)、[核心运行时规划](./DSH_CORE_RUNTIME.md)、[官方插件标准](./DSH_PLUGIN_STANDARD.md)、[插件化远景](./DSH_PLUGIN_VISION.md)、[实验室插件设计](./LAB_PLUGIN_DESIGN.md)

## 1. 目标与顺序

目标架构是：

```text
Electron 外壳
  ├─ 窗口 / 托盘 / OS 通知 / 关闭驻留 / daemon 复用 / 升级
  └─ 主进程内 Host
       ├─ Web UI 静态资源
       ├─ 同源 /api/* + WebSocket
       ├─ 认证 / 授权 / 上传 / 下载 / 任务
       └─ 业务服务 → dsh SDK / dsh-im / MCP / Rust EAA CLI
```

实施顺序固定为：

1. **W1：WebUI 全功能可控制。** 先证明所有产品功能都能通过 Web 使用。
2. **W2：桌面壳加载 Web 模式。** 桌面与浏览器共用同一 Renderer 和 Host 数据面，正常业务路径零 Electron IPC。
3. **W3：主进程 Host、同源与零胶水。** 主窗口直接加载 loopback 同源地址，删除 `app://`、认证转发、WS shim、业务 preload 和业务 `ipcMain`。

不能反过来先删 preload 或 `app://`，否则会出现不可回退的功能空洞。

## 2. 当前基线（W3 完成后，2026-12-01）

- 28 个 API 域、208 个逻辑通道已进入访问策略；逻辑 `ipc` 名称为历史命名，实际传输是 Host HTTP/WS RPC。
- 内部 Host 在主进程内绑定 `127.0.0.1:0`；主窗口直接加载 loopback 同源入口，页面、`/api/*`、WS、上传下载与 dsh-im `/im/*` 同源。
- 一次性 launch token 仅用于 bootstrap，随后交换 HttpOnly Cookie 并 303 到干净 URL；内部 Host 与远程 WebUI 的 token、Cookie 和上传目录隔离。
- `app://`、认证转发、WS shim、preload/contextBridge、`window.api` 业务回退和业务 `webContents.send` 已删除；生产业务 `ipcMain` 注册为零。
- WebUI 已具备 opaque fileId、受控下载、打印/PDF、备份、dsh-im 代理、心跳、重连快照、事件隔离和幂等重放。
- 真实 Electron/Chromium 探针通过：HTTP 与独立 HTTPS、390×844 移动视口与 1280×800 桌面视口、`nativeIpcCalls=0`、`registeredNativeChannels=0`，上传回读、备份 ZIP、hello/snapshot、dsh-im、精确证书信任、错误 Host/旧 token 拒绝与端口释放均通过。
- 最终验收命令：`npm test`、`npm run typecheck`、`npm run lint`、`npm run build`、`npm run check:bundle`、`npm run ipc:contract`、`npm run verify:webui:boot`、`npm run verify:dsh`、`npm run verify:eaa`、`npm run doc:check`。
- Windows/macOS/Linux 三平台质量门禁与 Web boot 探针均已通过（CI run 46650467842）；仓库既有的 Dependency Review 检查仍因依赖图 API HTTP 403 失败，与本次代码无关。

### 旧路线图编号映射

| 旧编号 | 与新阶段的关系 |
|:---|:---|
| 旧阶段 1：宿主授权与安全底座 | W1 的安全基础，不代表 Web 功能已完整 |
| 旧阶段 2：内部 Host 与生命周期 | W2 的中间态基础，不代表直接 loopback 同源或零业务 IPC |
| 旧阶段 3：`eaa-lab` 垂直闭环 | 独立产品工作，不冒充 W3 |
| 旧阶段 4：收口与换壳准备 | 拆入 W3；MyGo POC 必须等 W3 退出 |

## 3. 不变的边界

- 教师对话固定 `dsh --profile sdk`，不回退 Pi 驱动。
- 连接中心使用 `dsh --profile web` 与 dsh-im。
- 一个功能一个官方形态 bundle；不另开插件加载通道。
- 学生数据与实验室台账继续由 Rust EAA CLI 唯一写入。
- 教师机不现场执行 `dsh plugin add`，不随包 pnpm。
- EAA 保留现有 React UI；是否改用官方 DSH UI另属产品决策。
- 同源不等于无认证；Host 仍须验证 Cookie、Host、Origin、来源地址与 principal。
- 不把 dsh SDK JSON-RPC、MCP HTTP、Rust stdin/stdout 误称为 Electron IPC。

## 4. W1：WebUI 全功能可控制

**实施时阶段边界：先补 Web 功能与 Host HTTP 能力，再改变桌面壳。以下为已实施记录，最终功能证据以功能矩阵和验收审计为准。**

### W1.1 建立能力模型与功能矩阵

- 以 [WEBUI_FEATURE_MATRIX.md](./WEBUI_FEATURE_MATRIX.md) 为验收清单，按用户可见功能而非通道数量逐项回填。
- 区分 `host`、`web-admin`、`teacher`、`readonly`；`web-admin` 默认仅 loopback，远程管理需显式授权与二次认证。
- 调用上下文增加服务端推导的 `surface`、`capabilities`、`clientId`，后续增加 `sessionId/runId`。
- RPC 错误返回 `code/capability/recoverAction`；页面按能力禁用、隐藏或改写操作。
- 不把现有 teacher token 静默升级为 admin。

**验收：** 功能矩阵每行都有 Web 路径或明确产品例外；越权操作显示明确原因；未分类能力默认拒绝。

### W1.2 建立统一文件平面

- 上传返回 opaque `fileId/uploadId`，不返回主机绝对路径。
- 浏览器本地文件优先 File API；Host 文件读取改为 fileId、上传根或会话根约束。
- 修复 `sys:read-file`、聊天附件、学生导入、EAA 导出、批改扫描件的文件链路。
- 上传增加归属、过期、大小、MIME 校验；保留现有 200MB、并发槽和 503 重试。

**验收：** 手机上传 TXT/XLSX/PDF/ZIP 后业务可用；任意路径、`..`、符号链接、伪造 fileId 全部拒绝。

### W1.3 修复 Web 业务断点

- 修复 `grading:import-papers`、`grading:extract-rubric`、`grading:calibrate-overlay-template` 的 ACL/handler 双重拒绝。
- 将 `grading:read-paper-file` 改为任务作用域业务读取。
- 逐域检查 Models、Agents、Skills、MCP、Cron、Privacy、Settings、Logs、Backup 的写操作，确认 Web 标准能力或 Host 任务可承接。
- 修正 `public-read` 中实际有写副作用的分类和 `business-write` 中纯只读的分类。

**验收：** 批改“创建 → 上传 → 归组 → AI 批改 → 复核 → 发布 → 导出”浏览器闭环通过。

### W1.4 补齐下载、导出与备份

- `saveAs` 增加 Web 下载分支；新增受控下载任务与短期一次性 ticket。
- 学生模板、排名、CSV、PDF、日志、workspace 文件、仪表盘、备份 ZIP 均走下载端点。
- 备份创建改为 Host 任务 + 下载；恢复改为上传 ZIP + Host 任务 + 状态查询。
- 删除自动备份属于 `web-admin` 业务操作；恢复/重置增加二次认证和明确重启提示。

**验收：** 浏览器可下载 XLSX/CSV/PDF/日志/会话文件/备份；远程操作不在 Host 弹文件对话框。

### W1.5 打印与 PDF 任务化

- 从 grading handler 抽出打印服务，使用独立隐藏任务窗口加载受控打印文档。
- 普通打印使用 `window.print()`；精确 B5/8K/16K、双面、批注 PDF 使用 Host PDF 任务 + 下载。
- 不打印主窗口，不接收 renderer 提交的任意 HTML/JS。
- 打印机枚举仅向 `host` 或明确授权的桌面 surface 返回。

**验收：** 纸张、页序、边距、背景、批注层与桌面一致；任务结束清理窗口、定时器和临时文件。

### W1.6 dsh-im Web 化

- 增加固定 `/im/*` 同源代理，只允许内部 dsh-im Host，处理重定向、Cookie、WebSocket 和外链。
- React 连接中心在 Web 端使用 iframe 或新标签；桌面可继续用 `WebContentsView` 作为优化。
- progress/closed/install 状态统一走 Web 事件，不再依赖直接 `webContents.send`。

**验收：** 手机浏览器可打开连接中心、扫码登录、查看频道和状态；token 不进入 React；代理不能变成任意内网代理。

### W1.7 补全事件、重连与幂等

- 增加 WS 心跳、能力发现、连接 generation 和离线状态。
- 事件增加 `sessionId/runId/taskId/clientId` 并由服务端过滤；确认/提问显式绑定 owner。
- 重连后重新拉取快照，不盲目补发普通事件；创建/导入/保存使用幂等键。
- 修复普通 `send` 断线静默丢弃和结构化错误码丢失。

**验收：** 双客户端不串事件；半开连接可恢复；重连不重复写入；旧 generation 不覆盖新状态。

### W1.8 浏览器全功能回归

- 使用真实 Chromium 与生产构建覆盖功能矩阵，断言 `window.api === undefined`、无 Electron 全局、无 preload。
- 覆盖 HTTP/HTTPS、390×844 移动视口与 1280×800 桌面视口、前后台切换、断网重连、重复点击和危险操作二次确认。
- 远程操作期间 Host 文件对话框计数为 0。

**W1 退出条件：** 所有产品功能都有 Web 实现；本地 Web 管理端可控制全部产品功能；远程 teacher 可完成全部教师流程；真实浏览器 E2E 全绿；桌面加载方式尚未最终迁移。

## 5. W2：桌面壳加载 Web 模式

**实施时阶段边界：先让桌面使用同一 Web 端，再删除兼容层。W2 已由真实 Electron 探针验收，随后 W3 完成删除。**

### W2.1 显式 Web 壳模式

- Renderer 启动强制安装同源 Web bridge；`getAPI()` 只返回 Host Client，IPC 回退已删除。
- 桌面与浏览器使用同一份 Renderer 构建。

**验收：** 打包桌面即使存在 `window.api`，业务仍走 Host。

### W2.2 开发态统一走 Host

- 开发态也启动内部 Host，由 Host 代理 Vite 静态资源与受控 HMR WS。
- 若 HMR 暂不支持，则加载构建产物，不能继续走原生 IPC。

**验收：** `npm run dev` 与生产使用同一 Web bridge，开发业务 IPC 为零。

### W2.3 启动失败与退出收口

- 关键 handler 注册失败 fail-closed；Host 失败显示恢复页，不回退 IPC。
- `will-quit` 等待 Host、WS、上传和 dsh-im 子进程关闭。

**验收：** 无“Web 失败悄悄变 IPC”；退出无残留端口、连接和子进程。

### W2.4 真实 Electron 零业务 IPC 探针

- 在真实 Electron 中给 `ipcMain.handle/on` 加探针，执行设置、Agent、对话、学生、上传、写操作和事件订阅黄金流程。
- 断言业务 IPC 调用为 0，内部 WS 使用正确 principal。

**验收：** 不是只测 shim 字符串，而是证明运行时零业务 IPC。

### W2.5 外壳生命周期接入 Host 事件

- 托盘、OS 通知、关闭驻留、窗口激活、后台 daemon 复用、升级流程由 Shell 订阅 Host 事件或调用 Host 管理接口。
- 外链继续用 `setWindowOpenHandler`，不增加 renderer IPC。

**验收：** 桌面既有托盘、通知、关闭、驻留和升级行为不回归。

### W2.6 打包桌面回归

- 同一 Renderer、同一 Host 数据面覆盖桌面与浏览器功能矩阵；W2 验收后兼容层已在 W3 删除。

**W2 退出条件：** 桌面正常业务全部走 Web；真实探针证明业务 IPC 为零；W1 功能不回归。短期兼容层已在 W3 删除。

## 6. W3：主进程 Host、同源与零胶水（已完成）

本地实现与真实 Electron 验收已完成；三平台远端运行状态见第 2 节。

### W3.1 抽离无 Electron 依赖的 Host 核心（已完成）

- 静态 MIME/路径工具位于 `services/webui/static-files.ts`。
- `rpc/registry.ts` 不依赖 Electron；Host 调用上下文由 AsyncLocalStorage 传播。
- 存量 handler 通过带显式 WS event sink 的兼容事件形状工作；生产不注册业务 `ipcMain`。

**验收：** Registry 与静态服务可在纯 Node 测试运行。

### W3.2 统一进程内 Host 装配（已完成）

- 主进程内启动 Host，绑定 `127.0.0.1:0`，同时提供 Renderer、`/api/*`、WS、上传、下载和任务端点。
- 内部 Host 与远程 WebUI 不共享 token、Cookie、session 或 uploads 目录。

**验收：** 一个进程内 Host 承担桌面业务，不新增 sidecar。

### W3.3 同源 Cookie 引导与安全校验（已完成）

- 主进程加载一次性 launch URL，Host 交换内部 HttpOnly Cookie 后 303 到干净地址。
- 严格校验 Host、Origin、`Sec-Fetch-Site` 和 loopback；WS 只接受同源。
- Cookie 使用独立名称、host-only、`HttpOnly`、`SameSite=Strict`，不带 `Domain`。

**验收：** 最终 URL 无 token；React/sessionStorage 读不到内部凭据；跨站与 DNS rebinding 被拒绝。

### W3.4 主窗口直接加载 loopback（已完成）

- 生产、重试、崩溃重载都加载 `http://127.0.0.1:<port>/`。
- 删除 `app://` 注册、`handleAppRequest()`、WS shim、`ea-bearer.*` 和 `ws://app`。

**验收：** 真实主帧 URL 为 loopback 同源地址，源码与 bundle 无旧协议路径。

### W3.5 删除业务 IPC 与双轨事件（已完成）

- Renderer 只安装同源 Host Client；preload 入口与 contextBridge 已删除。
- 业务 `ipcMain.handle/on` 仅存在于 `VITEST=true` 的测试环境；`setWebApiOverride()` 是 Host Client 安装函数的历史命名，不是 IPC 回退。
- dsh-im 等剩余事件统一走 Host event broker。

**验收：** renderer 无 `ipcRenderer`；业务 `ipcMain` 为零；桌面与浏览器收到同一事件源。

### W3.6 清理契约、构建与旧测试（已完成）

- 契约门禁校验 Host RPC、权限与原生 allowlist。
- 旧协议、shim 和 preload 业务测试已删除；逻辑通道的历史 `ipc` 命名保留，以免无收益地扩大机械重命名。
- 构建仅保留 main + renderer；产物回收和 orphan 检查只以 `index.cjs` 为入口。

**验收：** build、bundle、RPC contract 全绿，旧命名不再暗示业务 IPC。

### W3.7 三平台产物级验收（已完成）

- 真实 Electron Web boot 门禁覆盖首屏、静态资源、`/api`、同源 WS、业务调用、事件、上传下载、备份、dsh-im 与退出清理。
- Windows、macOS、Linux 都使用随机 loopback 端口，不使用固定端口；Linux 使用 `xvfb-run`。

**W3 退出条件：** 三平台产物均通过；主窗口直接 loopback 同源；零自定义协议、零 WS shim、零业务 IPC；远程 WebUI 与内部 Host 严格隔离。全部条件已由本地探针与三平台 CI 共同满足。

## 7. 已实施边界与回滚原则

代码按以下逻辑边界收口（已提交到功能分支 `feat/dsh-in-process-host-webui` 并通过 PR #69 验收）：

1. W1-A：功能矩阵、角色/surface/capability、结构化错误。
2. W1-B：opaque fileId 与统一文件平面。
3. W1-C：下载、导出、备份任务。
4. W1-D：打印/PDF 任务。
5. W1-E：dsh-im Web 代理。
6. W1-F：心跳、事件隔离、幂等与 Renderer 回归。
7. W2-A：显式 Web 壳模式。
8. W2-B：开发态内部 Host 与 HMR 代理。
9. W2-C：真实 Electron 零业务 IPC 探针与外壳生命周期。
10. W3-A：静态工具与 RPC Registry 解耦。
11. W3-B：进程内同源 Host 与 Cookie 引导。
12. W3-C：主窗口直接 loopback，删除 `app://`/shim。
13. W3-D：业务 API 迁出 preload、事件迁移、删除业务 IPC。
14. W3-E：契约/构建/旧测试清理与三平台产物门禁。

回滚按阶段关闭新入口，不静默退回业务 IPC。W2 的短期兼容层已在 W3 验收后删除；若回滚 W3，必须恢复完整旧桌面版本，不能在现行 Renderer 中重新引入 IPC 回退。

## 8. 验证矩阵

| 层次 | 必跑验证 | 重点 |
|:---|:---|:---|
| 文档 | `npm run doc:check`、`git diff --check` | 状态、链接、阶段与代码事实一致 |
| W1 权限 | 角色/surface/capability、结构化错误、远程不弹框 | 默认拒绝、web-admin 不等于 host |
| W1 文件 | 上传、fileId、下载 ticket、路径与符号链接 | 不泄露主机路径、不可任意读写 |
| W1 业务 | 批改、模型、Agent、技能、MCP、Cron、隐私、设置、日志、备份 | 功能矩阵全闭环 |
| W1 连接 | dsh-im 代理、Cookie、重定向、WS、外链 | 不能成为任意代理 |
| W1 可靠性 | 心跳、双客户端事件隔离、重连快照、幂等 | 不串事件、不重复写 |
| W2 桌面 | 真实 Electron 零业务 IPC、开发态 Host、退出清理 | 正常路径不依赖兼容层 |
| W3 Host | loopback Cookie、Host/Origin/Sec-Fetch-Site、同源 WS | 同源但仍有认证 |
| W3 产物 | Windows/macOS/Linux Web boot | 首屏、API、WS、业务、任务、退出 |
| dsh | `npm run verify:dsh`、`npm run verify:dsh:boot` | sdk/web、工具桥、IM 面板不回归 |
| Rust | `cargo test`、`cargo clippy`、`cargo fmt --check` | 唯一写入、锁、原子写、损坏输入 |

## 9. 明确不做

- 不在 W1 先改桌面壳。
- 不用“通道已分类”代替“Web 功能可操作”。
- 不把同源写成零鉴权。
- 不新增私有 Host sidecar 或 Node IPC 控制面。
- 不新增 `window.native` 业务 IPC 桥。
- 不把 EAA 全部 handler 改写成 Cordis 插件。
- 不在 W3 完成前启动 MyGo/原生 UI 重写。

## 10. 最终审计证据（2026-12-01）

| 范围 | 证据 |
|:---|:---|
| W1 权限与文件 | 208 个通道全部分类；fileId 归属/TTL/realpath、下载 ticket、结构化拒绝与远程不弹框测试 |
| W1 业务闭环 | 对话、Agent、模型、学生、班级、学业、批改、实验室、技能/MCP、Cron、隐私、报告、设置、日志、备份、连接中心逐域复核 |
| W1 本轮修复 | 隐私 Web 备份隔离暂存；报告受控下载；loopback Web 管理端恢复后重启；WebUI 自管理 ACL/handler 对齐；教师能力提示、日志文案与浏览器通知 |
| W2 桌面 | 开发态也走内部 Host；真实 Electron 业务 IPC 调用与注册均为 0；失败不回退 IPC |
| W3 同源 | 一次性 bootstrap → HttpOnly Cookie → 干净 loopback URL；HTTP/HTTPS 页面、API、WSS、上传下载同源；无 preload/contextBridge/`window.api`/`app://` |
| 浏览器 | 真实 Chromium 生产 Renderer；390×844 与 1280×800 无横向溢出；精确证书信任、错误 Host/旧 token 拒绝、上传回读与前后台通知回退 |
| 构建 | main + renderer 两套 Vite；`index.cjs` 可达性回收；bundle、逻辑 RPC 契约、dsh、EAA、文档门禁 |
| 远端状态 | Windows/macOS/Linux 质量门禁与 Web boot 全通过（CI run 46650467842）；Dependency Review 为仓库既有 HTTP 403 基础设施问题 |

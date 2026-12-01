# ADR 0012：Electron 外壳、进程内 Host 与同源 Web 数据面

- 状态：Accepted
- 日期：2026-12-01
- 替代：[ADR 0009：内部 Host 与认证转发](./0009-internal-host-and-authenticated-forwarding.md)、[ADR 0004：contextBridge，not nodeIntegration](./0004-contextbridge-not-nodeintegration.md)
- 修订：[ADR 0010：WebUI principal 与通道策略](./0010-webui-principal-and-channel-policy.md) 中与表面、能力和内部桌面认证相关的条款
- 相关：[DSH 三阶段适配路线图](../DSH_ADAPTATION_ROADMAP.md)、[WebUI 功能矩阵](../WEBUI_FEATURE_MATRIX.md)、[架构总述](../ARCHITECTURE.md)

## 背景

用户已确认采用 DSH 桌面架构方向：

```text
Electron 外壳 + 主进程内 Host + 同源加载 Web UI
```

Host 在 `127.0.0.1` 上同时提供页面和 `/api`，渲染进程通过标准同源 HTTP/WebSocket 使用业务；Electron 外壳继续负责窗口、托盘、通知、关闭驻留、后台复用和升级等桌面生命周期。

这不等于“把静态网页打包成桌面应用”，也不等于“零鉴权”。DSH Web 运行时已经有静态服务、`/api`、WebSocket、launch token 和 HttpOnly Cookie。需要消除的是自定义协议、页面 shim、业务 IPC 和双套 Renderer 入口，而不是 Host 的认证与授权。

W3 已完成：生产桌面通过 `http://127.0.0.1:<port>/` 同源入口访问主进程内 Host；旧 `app://`、认证转发、WebSocket shim、preload、业务 IPC 回退和直接 `webContents.send` 已移除。真实 Electron 探针已验证业务 IPC 调用与注册均为 0。

## 决策

### 1. 参考架构与 EAA 边界

DSH 桌面参考架构是：

```text
Electron Shell
  ├─ 窗口 / 托盘 / OS 通知 / 关闭驻留 / daemon 复用 / 升级
  └─ 进程内 Host
       ├─ 官方 Web UI 静态资源
       ├─ /api/* HTTP RPC / Fetch
       ├─ WebSocket 流与事件
       ├─ 认证、授权、上传、下载、任务
       └─ 业务服务与插件运行时
```

EAA 复用同一 Host/Web 数据面架构，但继续使用现有 React 界面。是否改用官方 DSH Web UI 属于独立产品决策，不在本 ADR 中隐含改变。

### 2. 按 W1 → W2 → W3 实施

1. **W1：WebUI 全功能可控制。** 先把所有产品功能接到 Web 标准和 Host HTTP/Remote 能力上，不先改变桌面壳。
2. **W2：桌面壳加载 Web 模式。** 桌面与浏览器共用同一 Renderer 和 Host 数据面，正常业务路径零 Electron IPC。
3. **W3：主进程 Host、同源与零胶水。** 主窗口直接加载 loopback 同源地址，删除 `app://`、认证转发、WS shim、业务 preload 和业务 `ipcMain`。

W1 未完成前不删除桌面兼容路径；W2 未证明零业务 IPC 前不删除旧适配层；W3 才做最终收口。该顺序已执行完毕，W3 已完成最终收口。

### 3. 最终进程与组件职责

- **Renderer**：纯沙箱 Web 客户端，只通过同源 HTTP/WS 访问 Host；不依赖 Electron 全局、preload、contextBridge 或 `window.api`。
- **Electron Shell**：窗口、托盘、OS 通知、关闭/最小化、后台驻留、daemon 复用、自动启动、更新安装、退出。
- **进程内 Host**：静态资源、`/api/*`、WS、认证、授权、上传、下载、打印/PDF/备份任务、事件扇出、优雅关停。
- **业务服务**：对话、Agent、学生、班级、学业、批改、实验室、设置等，不直接依赖 Renderer。
- **dsh SDK / dsh-im / MCP / Rust CLI**：继续使用各自现有传输；它们不是 Electron IPC，不在本 ADR 中取消。

### 4. 同源传输与认证

- 内部 Host 只绑定 `127.0.0.1`，端口由系统分配。
- 主窗口最终加载 `http://127.0.0.1:<port>/`；页面、静态资源、`/api/*`、WS、上传和下载必须同源。
- 主进程生成每启动一次的随机 launch token，仅用于首次换取内部 HttpOnly Cookie；Host 随后以 303 跳转到干净 URL。
- Cookie 使用独立名称、host-only、`HttpOnly`、`SameSite=Strict`，不带 `Domain`；内部 Host 与远程 WebUI 不共享 Cookie、token、session 或上传目录。
- HTTP 与 WS 都由服务端校验 Cookie、Host、Origin、`Sec-Fetch-Site` 和 loopback 来源；未认证请求不得读取静态入口。
- 内部桌面 principal 与远程 principal 分离；远程不能通过 query 参数自选管理员。

同源消除 CORS 和自定义握手，但不取消认证。launch token 不进入 React、sessionStorage、日志或静态 bundle。

### 5. 原生产品能力走 Host，不走 renderer IPC

文件对话框、WebContentsView 和 Electron 打印 API 都是实现手段，不是必须保留的产品功能。

- 文件选择使用浏览器 File API 与上传；保存、导出、备份、日志和会话文件使用受控下载。
- 普通打印使用 `window.print()`；精确纸张、双面、静默连打和批注 PDF 使用 Host 任务窗口或 Host 打印队列。
- dsh-im 在 Web 端通过固定 `/im/*` 同源代理访问；桌面可继续用 `WebContentsView` 作为优化。
- 更新安装、重启、托盘、OS 通知和窗口行为由 Shell 内部处理，或通过桌面 principal 专用的 Host 管理接口触发。
- 不新增 `window.native` IPC 桥，不向页面暴露通用 `invoke/on/send`。

### 6. 事件与生命周期

- 业务事件只经 Host event broker 扇出，不再向 Renderer 直接 `webContents.send`。
- 事件按 principal、surface、clientId、sessionId/runId/taskId 过滤；确认与提问显式绑定 owner。
- Host 启动失败 fail-closed，不回退业务 IPC。
- 开发态与生产态使用同一 Host 数据面；Vite 仅作为受控开发代理。
- Shell 在退出时等待 Host、WS、上传、打印任务和 dsh-im 子进程完整关停。

### 7. 明确禁止

- `app://index`、`ws://app`、自定义应用协议。
- Electron 认证 HTTP 转发器 `handleAppRequest()`。
- 文档起始注入 WebSocket shim。
- `ea-bearer.*` WebSocket 子协议。
- 页面注入后端地址、Bearer token 或自定义认证全局对象。
- 业务 `ipcRenderer`、业务 `ipcMain.handle/on`、`window.api` 业务回退。
- 把 EAA 全部 handler 重写成 Cordis 插件作为去 IPC 的前提。

## 来源与可验证边界

随包 `@deepseek-ai/dsh@0.2.2-rc.5` 源码可验证：

| 能力 | 本地源码 |
|:---|:---|
| 进程内 profile runner | `node_modules/@deepseek-ai/dsh/src/profile-boot.ts` 的 `runProfile()` |
| HTTP/WS WebServer | `node_modules/@deepseek-ai/dsh-host-webserver/src/index.ts` |
| 静态 SPA 服务 | `node_modules/@deepseek-ai/dsh-host-frontend-static/src/index.ts` |
| launch token 与 Cookie | `node_modules/@deepseek-ai/dsh-client-connection/src/browser-auth.ts` |
| `/api` HTTP RPC | `node_modules/@deepseek-ai/dsh-client-connection/src/rpc-host.ts` |
| WS mux | `node_modules/@deepseek-ai/dsh-api-gateway/src/index.ts` |
| 同源 Host/Origin 校验 | `node_modules/@deepseek-ai/dsh-client-connection/src/api-request-trust.ts` |

npm 包未发布 Electron Desktop 外壳源码；包内 `docs/architecture.md`、`web-server.md` 和 webserver README 仍描述私有 Host、`file://` 与 Node IPC。这些描述与本 ADR 的目标不一致，不能作为现行 Desktop 实现证据。本 ADR 的“主进程内 Host + 同源 Web UI”是用户已确认的项目架构决策，以 rc.5 Web runtime 源码作为能力基础。

## 后果

- 桌面与浏览器共享同一业务契约，Web 功能完整性成为独立可验收阶段。
- Electron 适配层变薄，但 Host 业务与生命周期不会消失。
- 需要新增 Web 文件平面、下载/打印/备份任务、dsh-im Web 代理和真实浏览器 E2E。
- 旧 `app://`、shim、preload 和业务 IPC 已在 W3 中删除。
- 不承诺安装包体积自动下降，也不在本 ADR 中启动 Qt/MyGo 原生 UI 重写。

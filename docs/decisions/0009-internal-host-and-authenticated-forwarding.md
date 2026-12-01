# ADR 0009：内部 Host 与认证转发（历史）

- 状态：Superseded
- 日期：2026-12-01
- 替代者：[ADR 0012：Electron 外壳、进程内 Host 与同源 Web 数据面](./0012-electron-shell-in-process-host-same-origin-web.md)
- 相关：[统一适配路线图](../DSH_ADAPTATION_ROADMAP.md)、[contextBridge ADR](0004-contextbridge-not-nodeintegration.md)

> 本 ADR 记录了 `app://index`、Electron 认证 HTTP 转发和迁移期 `window.api` 方案。用户已确认新的 DSH 桌面宿主架构，本 ADR 不再代表当前决策。其中 loopback、独立凭据、remote/desktop 分权等安全目标由 0012 继承；应用协议、请求转发、私有 Host 子进程和业务 IPC 回退被明确废弃。

## 背景

桌面 React 通过 preload/IPC 访问主进程，浏览器通过 WebUI Gateway 访问同一套 handler。两套入口长期并存，使换壳、权限和生命周期逻辑重复。官方 DSH Desktop 也不是“零 IPC、零鉴权”，而是私有 Host 子进程、应用协议、认证 HTTP 转发与窄 Node 控制面。

## 历史决策

1. 内部 Host 仅绑定 `127.0.0.1` 随机端口，每次启动生成独立凭据，不复用局域网 WebUI 的令牌、端口、开关或权限。
2. 内部 Host 与局域网 WebUI 复用同一套静态资源、HTTP/WS RPC、上传和事件扇出核心，不另抄协议。
3. 桌面窗口通过同源应用协议访问，由 Electron 将应用请求认证转发到内部 Host；校验 scheme 与 authority，不向 renderer 暴露后端地址和凭据。
4. 启动顺序为：注册 handler → 启动内部 Host → 取得实际端口 → 加载应用页面。Host 启动失败时显示原生恢复页，迁移期可回退现有 IPC 入口。
5. preload 的最终形态是 `window.native`，只承载桌面原生能力；业务 invoke/send/event 统一走 Web 数据面。迁移期间保留 `window.api` 适配器，不能一次性切断现有页面。
6. 原生桥只保留打开/保存、静默打印/PDF、更新安装、dsh-im 顶层视图等少数能力。托盘、safeStorage、窗口生命周期留在宿主。

## 历史后果

- 桌面与浏览器共享业务契约，未来 MyGo Web 壳可复用 React 和 Node sidecar。
- 内部 Host 与远程 WebUI 必须使用不同 principal 和通道策略，不能把“同源”当作“无鉴权”。
- 需要处理启动失败、断线重连、订阅恢复和旧 generation 结果覆盖。
- 这是一条渐进替换路线，不承诺自动减少安装包体积，也不在本轮重写 Qt/MyGo。

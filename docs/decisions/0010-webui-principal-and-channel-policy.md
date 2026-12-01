# ADR 0010：WebUI principal 与通道策略

- 状态：已接受；表面与能力条款由 [ADR 0012](./0012-electron-shell-in-process-host-same-origin-web.md) 修订
- 日期：2026-12-01
- 相关：[统一适配路线图](../DSH_ADAPTATION_ROADMAP.md)、[ADR 0012](./0012-electron-shell-in-process-host-same-origin-web.md)

> 本 ADR 的 principal、默认拒绝、双层授权、文件根目录和交互归属政策继续有效。ADR 0012 进一步区分 `host / web-admin / teacher / readonly` 与 `surface / capabilities`；内部桌面使用独立 HttpOnly Cookie，原生产品能力通过 Host HTTP/Remote 提供，不再新增 renderer IPC 桥。

## 背景

WebUI Gateway 当前复用完整 IPC Registry，所有已认证客户端共享同一令牌，事件也没有按会话隔离。其结果是远程客户端可调用更新、重置、文件读取、打印和 dsh-im 原生视图等本应受限的能力。

## 决策

1. 每个连接绑定 principal，至少区分 `admin`、`teacher`、`readonly`；内部桌面连接与远程浏览器连接不得互相提权。
2. 每个 invoke/send/event 通道必须声明策略：公开只读、业务读写、宿主管理、原生设备。未分类通道默认拒绝远程访问。
3. 原生对话框、备份恢复、打印、dsh-im 视图、更新和重置仅桌面 principal 可用；远程管理能力不因持有 WebUI 令牌而开放。
4. 事件按 principal、会话和 runId 过滤。教师确认/提问绑定发起运行和目标客户端，其他客户端不能应答。
5. 文件读取使用允许根目录或文件句柄，拒绝任意主机绝对路径；WebUI 保存使用服务端导出任务和受控下载。
6. 权限判断发生在网关与业务 handler 两层：网关做通道级拒绝，handler 继续校验参数、资源和运行归属。

## 后果

- 需要维护完整通道清单，并由逻辑 RPC/通道契约门禁阻止新增未分类通道。
- 现有远程 WebUI 的部分管理功能会明确不可用，页面应显示原因，而不是静默失败。
- 桌面 principal 保留现有完整功能；任何桌面能力收窄都必须有回归测试。
- 该模型是后续内部 Host 分权和插件 manifest 权限的基础。

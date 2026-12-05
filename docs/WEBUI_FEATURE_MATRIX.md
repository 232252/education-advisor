# WebUI 功能矩阵与 W1 验收清单

- 状态：功能实现、本地验收、真实 Chromium HTTPS/移动视口验收与三平台远端 CI 均完成
- 日期：2026-12-01（2026-12-03 更新：连接中心登录会话改由主进程托管、设置卡改造、远程控制手机图标、自部署中继）
- 相关：[DSH 三阶段适配路线图](./DSH_ADAPTATION_ROADMAP.md)、[ADR 0012：Electron 外壳、进程内 Host 与同源 Web 数据面](./decisions/0012-electron-shell-in-process-host-same-origin-web.md)、[架构总述](./ARCHITECTURE.md)

## 1. 目标口径

W1 的目标不是“把 Electron API 全部暴露给浏览器”，而是：

> 所有产品功能都有 Web 实现；本地 Web 管理端可以控制全部产品功能；远程教师可以完成全部教师流程；真正属于操作系统外壳的能力留在 Electron Shell。

“功能存在”和“允许远程调用”是两件事。权限策略可以拒绝远程调用，但页面必须给出明确原因，不能静默失败或落回原生 IPC。

## 2. 当前基线

- 28 个 API 域、223 个逻辑通道已进入访问策略；逻辑 `ipc` 名称为历史命名，实际传输是 Host HTTP/WS RPC。
- 当前策略统计：public-read 62、business-write 76、host-admin 70、native-device 15；teacher 可调用 138 个，web-admin 可调用 208 个，仅 native-device 不可用。
- WebUI 已接通 opaque fileId、受控下载、打印/PDF、备份、dsh-im `/im/*`、心跳、重连快照、事件隔离与幂等重放。
- W3 已移除 `app://`、WS shim、preload/contextBridge、`window.api` 业务回退和生产业务 `ipcMain`；桌面与浏览器使用同一 Renderer 和 Host 数据面。
- 真实 Electron 探针验证业务 IPC 调用与注册均为 0，并覆盖同源页面/API/WS、上传回读、备份 ZIP、hello/snapshot、dsh-im 和退出清理。

## 3. 能力边界

| 层次 | 应承担的能力 |
|:---|:---|
| Web 标准 | 文件选择、File API、Blob 下载、`window.print()`、剪贴板、响应式布局、浏览器 Notification、Hash 路由 |
| Host HTTP/Remote | 业务 RPC、opaque fileId、上传、文件流下载、导出任务、PDF 任务、备份任务、dsh-im 同源代理、能力发现、事件隔离、审计 |
| 真正桌面/Host | 托盘、窗口关闭/最小化、自动启动、Host 静默打印队列、更新安装与重启、Host 进程生命周期、safeStorage/keystore、任意主机文件系统 |

任意主机路径读取不应成为产品功能。远程操作不得在教师电脑上弹出模态文件对话框。

## 4. 角色与表面

| 角色 | 业务读写 | Web 管理 | 原生设备 | 默认范围 |
|:---|:---:|:---:|:---:|:---|
| `host` | 是 | 是 | 是 | 内部可信桌面 Host |
| `admin` | 是 | 是 | 是 | 仅旧内部 host 的兼容别名 |
| `web-admin` | 是 | 是 | 否 | 默认仅 loopback；恢复后的重启与 WebUI 自管理仅限 loopback，远程管理需显式授权与二次认证 |
| `teacher` | 是 | 否 | 否 | 远程教师流程 |
| `readonly` | 否 | 否 | 否 | 只读查看 |

`surface` 由服务端推导为 `internal-host` / `desktop-shell` / `remote-web`，不能从请求参数提权。远程管理能力不因持有 WebUI 令牌而开放。

## 5. 用户可见功能矩阵

| 功能 | 页面/入口 | 涉及 API 域 | 当前 Web 状态 | 能力边界与验收重点 |
|:---|:---|:---|:---|:---|
| 对话与流式输出 | `/chat` | `ai`、`chat`、`settings` | 已接通 | 文本/工具流、附件 fileId、停止、排队、刷新恢复；模型配置写操作限 web-admin |
| Agent 管理 | `/agents` | `agent` | 已接通 | web-admin 可编辑配置/Soul/Rules、启停；teacher 可手动运行与中止 |
| 模型与密钥 | `/models` | `ai`、`ollama` | 已接通 | web-admin 可管理 Key、路由、自定义模型与 Ollama；teacher 只读 |
| 学生与档案 | `/students` | `eaa`、`profile`、`students` | 已接通 | 导入预览/应用、模板、排名、档案保存 |
| 班级与调班 | `/classes` | `class` | 已接通 | CRUD、归档、调班、进度、成绩分析 |
| 学业与成绩 | `/academics` | `academic` | 已接通 | 考试、录分、比较、成绩单；精确打印走 Host 任务 |
| 批改完整闭环 | `/grading` | `grading` | 已接通 | 创建→上传→归组→AI→复核→发布→CSV/PDF；静默连打仅 Host |
| 实验室台账 | `/lab` | `lab` | 已接通 | 查询、导入、缺口、确认写入、撤销；设置里的总开关 `general.labEnabled` 关闭后侧栏 / 全局搜索 / 技能页不再出现实验室，主进程拒绝全部 `lab:*` 读写（只藏入口，器材数据保留） |
| 实验申请 | `/lab` 右栏「实验申请」 | `lab`（申请相关通道）、`remote:*` | 已接通 | 教师在任意端（桌面 / 局域网 / 手机）都能看待处理数、通过 / 退回 / 删除（`business-write`）；「分享申请页面」只在本机桌面端出现（`native-device`）：中继签发 10 分钟、成功提交一次即作废的链接，申请人不需要配对或登录，提交经中继到设备的两个固定路径；申请存 `lab/applications.json`，不写台账 |
| 技能与插件 | `/skills` | `skill`、`mcp`、`dsh-im` | 已接通 | web-admin 可保存、删除、连接、测试与查看状态 |
| 定时任务 | `/scheduler` | `cron` | 已接通 | web-admin 可 CRUD、启停、立即运行、查看日志 |
| 隐私引擎 | `/privacy` | `privacy` | 已接通 | web-admin 可初始化、解锁、添加、锁定；备份写入隔离暂存并返回受控下载 |
| 报告中心 | `/reports` | `reports`、`agent` | 已接通 | 列表、阅读、生成、下载；下载复用报告目录真实路径边界 |
| 设置 | `/settings` | `settings`、`sys` | 已接通 | web-admin 可写普通设置、查看 WebUI 状态、打开管理与更换令牌；敏感路径脱敏 |
| 日志 | 设置/关于 | `log` | 已接通 | web-admin 可搜索、筛选、清空、导出；Web 成功提示不再拼主机路径 |
| 备份与恢复 | 设置 | `backup` | 已接通 | 创建、下载、上传、恢复、状态、删除；loopback web-admin 恢复后可重启，远程来源仍拒绝 |
| 连接中心 | 侧栏弹窗 / 设置「连接中心」卡 | `dsh-im`、`channels` | 已接通 | `/im/*` 同源代理、扫码、频道、状态、外链；dsh web 的登录会话由主进程托管并注入每个上游请求，不依赖浏览器里的 Cookie——桌面、局域网浏览器、手机经中继（`/app/<deviceId>/im/`）打开的都是同一块面板；远程面给 `/im/*` 的 CSP 做了三处调整（可同源嵌入、放行 dsh 自己的内联脚本与 eval），其余指令保留；上游 401 自动重引导，仍失败给中文提示与重试；原生视图仅 Host |
| 远程访问 | 设置「本机 WebUI 与远程访问 → 远程访问」/ 手机图标「远程控制」 | `remote:*`、独立 Go Agent | 已接通（仅桌面主窗口） | 默认关闭；区块与手机图标按 `native-device` 能力位渲染——手机 / 局域网浏览器里不显示也不轮询；loopback `remote-web` 网关固定 `teacher`；一次性二维码是 `<中继>/pair#<载荷>` 链接，手机相机扫了直接配对、不用再点按钮；扫码后先经 WSS 中继立即可用，P2P/TURN 打通后无感切换；单控制者 epoch；「自部署中继」开关（`general.remoteRelaySelfHosted`）；中继可开启账号登录——只有电脑端在「中继账号」里登录（口令进 keystore，`remote:login` / `remote:logout` 同为 `native-device`），手机扫码不受影响；页面/文件中继需明示隐私边界 |
| 文件选择与上传 | 全局 | `sys`、`upload` | 已接通 | opaque fileId、归属/TTL/MIME/realpath；不泄露主机路径 |
| 保存与导出 | 全局 | `sys`、`workspace`、`eaa`、`grading`、`log`、`reports` | 已接通 | CSV/PDF/XLSX/日志/会话文件/仪表盘/报告均走受控下载 |
| 打印与 PDF | 批改/学业 | `sys`、`grading` | 已接通 | 普通打印与 Host PDF；B5/8K/16K、双面、页序、边距、批注；静默连打仅 Host |
| 确认、提问与撤销 | 全局 | `teacher-confirm`、`agent-question` | 已接通 | clientId/runId 定向，其他客户端不能代答，超时清理 |
| 通知 | 全局/设置 | 应用内通知、浏览器 Notification | 已接通 | 授权后前台 Web 系统通知；后台/不支持时回退应用内通知 |
| 断线与恢复 | 全局 | WS runtime | 已接通 | 心跳、generation、重连快照、幂等写；不串事件、不重复写 |
| 更新与重启 | 设置/关于 | `sys` | 按边界开放 | Host 可检查/下载/安装/重启；loopback web-admin 仅可重启，远程 teacher 不可用 |
| 托盘/关闭/驻留 | 桌面外壳 | Shell 生命周期 | 不适用 | 真正桌面能力：最小化、托盘、激活、退出 |

## 6. API 域状态汇总

28 个 API 域均已有 Web 路径；差异在于角色允许范围，不再是“整域不可用”。`host` 覆盖全部产品能力，loopback `web-admin` 覆盖全部非原生设备能力，`teacher` 覆盖教师业务，`readonly` 仅查看。原生对话框、打印机枚举、静默连打、dsh-im 原生视图、自动更新安装与托盘仍属于 Host/Shell。

## 7. W1 验收用例组

### A. 权限与能力

- `teacher/readonly` 不能调用 `host-admin` 或 `native-device`。
- `web-admin` 可管理业务，但不能读取任意主机路径或触发原生对话框。
- 未分类能力默认拒绝；错误响应包含 `code/capability/recoverAction`。
- 远程操作期间 Host 的 `showOpenDialog/showSaveDialog` 调用计数为 0。
- 仅实际 loopback 来源的 `web-admin` 可请求重启或 WebUI 自管理；缺失来源与普通远程来源拒绝。

### B. 文件平面

- 上传返回 opaque fileId，不泄露主机绝对路径。
- 聊天附件、学生导入、EAA 导出、批改扫描件、隐私备份、报告下载全链路可用。
- `..`、绝对路径、符号链接、伪造 fileId、跨用户 fileId 全部拒绝。
- 下载验证鉴权、MIME、`Content-Disposition`、文件名和一次性 ticket。

### C. 业务闭环

- 批改完整闭环通过。
- Models、Agents、Skills、MCP、Cron、Privacy、Settings、Logs、Backup 的主要写操作可由 `web-admin` 完成。
- dsh-im 扫码登录、频道配置和状态管理可在浏览器完成。

### D. 可靠性

- 双客户端不串 session/run/task 事件和确认请求。
- 半开连接能在预期时间内心跳超时并重连。
- 重连后关键状态恢复；创建、导入、保存不重复执行。
- 旧 generation 的迟到响应不覆盖新状态。

### E. 真实浏览器

- 生产 Renderer 在真实 Chromium（Electron 45 / Chromium 156）运行，覆盖 HTTP 与独立 HTTPS loopback WebUI。
- 移动视口 390×844 与桌面视口 1280×800 均无横向溢出。
- `window.api === undefined`，无 Electron 全局、无 preload；bootstrap 后最终 URL 无 token。
- HTTPS 仅信任探针 session 内精确匹配的 leaf 证书；错误 Host、旧 token 无 Cookie 请求均被拒绝。
- 覆盖前后台切换、断网重连和危险操作确认；后台或不支持系统通知时回退应用内通知。

### F. 远程访问

- 远程访问默认关闭；Internal Host、owner token、`host`/`web-admin` 与 native 通道不可达。
- 二维码 120 秒单次有效，使用后轮换；新控制者挤掉旧控制者，旧 epoch 帧与重连均被拒绝。
- 扫码后立即经 WSS 中继可用，P2P / TURN 打通后无感切换，DataChannel 中途断开退回中继；关闭「允许经 WSS 中继连接」时仍是 P2P 优先、超时才报离线；UI 显示实际连接方式。
- 页面/上传下载/`/im/*` 的 TLS 中继隐私边界在授权前可见。
- 二维码内容是 `<中继>/pair#<base64url(JSON)>`：手机相机扫了直接落到配对页（配对页校验 `location.origin === payload.relay`），页面读到链接里的载荷就自动配对，不用再点「安全连接」。
- 远程面的连接中心 `/app/<deviceId>/im/` 可加载：中继会洗掉请求里的 Cookie 头，上游登录会话由桌面主进程注入；重定向与 Cookie Path 按外部前缀映射；`/im/*` 可被应用同源嵌入、dsh 自己的内联脚本与 eval 经远程 CSP 放行（`verify:webui:boot` 的 remote-face 一步在真实浏览器里验证）。
- 中继限流已修：带有效 `ea-remote-session` 的 `/app/` 请求不再按来源限流，每设备在途请求上限 8 → 128、全站 256 → 1024。`verify:webui:boot` 的 real-relay 一步（真实 Go 中继 + Agent，扫码到设置里的连接中心）由 `LIMITED` 变成完整断言：经中继的请求零 4xx/5xx、主进程 32 并发全部放行、静态资源逐字节一致。
- 远程访问区块与手机图标只在持有 `native-device` 能力的窗口出现；局域网 WebUI 与手机端的设置页不显示、不轮询。
- 两台桌面同时接入中继时路由隔离；停止共享后 Agent、PeerConnection 与本地授权全部清理。

## 8. W1 退出条件

- 本矩阵所有产品功能都有 Web 实现或明确产品例外。
- 本地 Web 管理端可控制全部产品功能。
- 远程 `teacher` 可完成全部教师流程。
- 远程操作不在 Host 弹文件对话框、不读任意路径、不触发原生视图。
- 真实浏览器 E2E 全绿。
- W2/W3 已完成：桌面主窗口直接加载主进程内 Host 的 loopback 同源地址，旧 preload 与 `app://` 已删除。

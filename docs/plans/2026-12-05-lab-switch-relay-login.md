# 实验室总开关、实验申请链接与中继登录 / 扫码直连计划

- 日期：2026-12-05
- 性质：实施计划（新能力 + 中继协议扩展，非架构重写）
- 基线：`origin/main` = `954e3b57`（release 3.3.7-beta.17）+ `630135fa`（渠道目录接线与实验室撤销、导出、历史补全 #73）
- 关联文档：[远程访问与 P2P 中继](../REMOTE_ACCESS.md)、[远程访问部署](../REMOTE_ACCESS_DEPLOYMENT.md)、
  [实验室插件设计](../LAB_PLUGIN_DESIGN.md)、[ADR 0011 实验室数据归属](../decisions/0011-lab-data-ownership.md)、
  [中继与 P2P 方案调研](../research/2026-12-05-relay-p2p-options.md)

---

## 0. 结论

一条需求里拆出五件事，放进同一个 PR，按工作包拆成多个提交：

| 工作包 | 内容 | 性质 |
| --- | --- | --- |
| WP1 | 实验室管理总开关（设置里直接关闭） | 新设置 + 入口收敛 |
| WP2 | 中继限流修复（已配对流量不受限、并发上限提高） | 已验证补丁入库 |
| WP3 | 中继账号登录（电脑端登录后才能用） | 中继协议 + 设置 UI |
| WP4 | 扫码直连：配对页免点击、中继立即可用、P2P 打通后无感切换 | 传输层行为变更 |
| WP5 | 实验申请一次性链接（经中继，10 分钟 / 一次提交） | 中继协议 + 新数据 |
| WP6 | DERP / OpenP2P 调研结论 | 文档 |

**不做**：更换中继实现（DERP、OpenP2P 均不适用，见 §8）、多账号管理、TURN 的 TCP/TLS 监听、线上中继的部署与重启。

---

## 1. 需求与已确认的取舍

| 问题 | 取舍 | 理由 |
| --- | --- | --- |
| 中继加了账号密码后哪一端登录 | **只有电脑端登录**，手机扫码即连 | 与 2026-12-02 确认的「二维码就是一次性授权，不做访客账号体系」一致；手机不输密码才谈得上「扫码直连」 |
| 实验申请页面从哪里打开 | **从中继分出去**，带一次性限制 | 申请人与管理员的电脑不必同一局域网；限制沿用配对码的模型（128 位随机、只存散列、限时、一次性） |
| 一次性限制的具体口径 | **10 分钟过期 + 一次成功提交即失效**；打开页面、拉取目录不消耗 | 「打开即失效」会被微信内置浏览器的链接预览抓取误烧；提交成功才消费，设备离线时保留以便重试 |
| 扫码直接走中继之后 P2P 怎么办 | **中继立即可用，P2P/TURN 打通后无感切换** | 既不再干等 9 秒，又保留 P2P 省中继带宽的价值 |

---

## 2. 事实基线

- 「实验室」是器材台账（楼 → 层 → 房间 → 柜体 → 层 → 器材，外加「实验 → 所需器材」的库存核对），台账
  `lab.json` 由 Rust `eaa lab` 子命令独占写入（ADR 0011）；页面在 `src/renderer/pages/Lab/`。
- 入口共四处：侧栏导航（`nav-items.ts` 第 7 项，Ctrl+7）、命令面板、技能页「打开实验室」链接（`PluginsTab.tsx`）、
  路由 `/lab`（`App.tsx`）。局域网 / 远程面可直接调用 `lab:*` IPC，所以开关必须在主进程强制，不能只藏 UI。
- `NAV_ITEMS` 的下标同时决定 Ctrl+1..9 的编号（`MainLayout.tsx`、`useGlobalShortcuts.ts`），直接过滤会让其后的
  页面编号漂移。
- 远程访问：手机扫码打开 `<中继>/pair#<载荷>` 后**还要点「安全连接」**才消费配对码（`pair.js`）；控制通道
  P2P 优先、固定等 9 秒才回退 WSS（`remote-transport.ts` 的 `P2P_TIMEOUT_MS`）。
- 中继：设备注册（`/device`）只校验设备密钥签名，**任何 P-256 密钥都能注册**；没有口令散列依赖。
- 中继限流：除 `/health`、`/pair`、`/pair.js` 外每个来源每分钟 40 个请求，已配对的 `/app/` 流量也计入；
  每设备同时最多 8 个在途请求。线上 Nginx 反代到只绑 loopback 的中继，所有客户端在中继看来是同一个地址。
  修复补丁 2026-12-04 已验证但未入库。
- Agent 的发送规则：DataChannel 打开就优先走它，否则走 WSS（`secure.go` 的 `sendInner`）；控制端只认一条
  「active」通道。两条通道并存时帧会乱序，而接收端对序号严格单调，乱序帧会被当重放丢弃——所以切换必须握手。

---

## 3. WP1 实验室总开关

- 设置键 `general.labEnabled`，默认 `true`（现有用户无感知）。接线照 `general.schedulerEnabled` 的总开关模式：
  `config/default-settings.json`、`src/shared/types/settings.ts`、`settings-handlers.ts` 的布尔校验。
- 设置 UI：`GeneralSection.tsx` 增加一行开关，说明「关闭只隐藏入口，台账数据保留」。
- 主进程强制：`src/main/services/lab/lab-switch.ts` 提供 `requireLabEnabled()`，关闭时抛出教师可读的错误。在
  `lab-handlers.ts` 的 `runLab`、导入预览、导出，`lab-tools.ts` 的 `runLab` 与三个写入工具，申请面板的分享入口前各拦一次；
  工具侧的拦截在 `requireTeacherConfirm` 之前，避免弹出确认框后才失败。（实施时没有新增 `ledger.ts`：
  两处 `runLab` 的调用方很分散，收口改动面大，逐点拦截更小且已有用例覆盖。）
- 渲染层：模块级 Zustand store 保存开关值，`App.tsx` 启动时读取，`SettingsPage.handleSave` 保存时同步。
  - `nav-items.ts` 顺序不动；`MainLayout.tsx` 按开关过滤渲染，快捷键编号仍取原始下标。
  - `useGlobalShortcuts.ts`：关闭时 Ctrl+7 不跳转，Ctrl+8/9 不变。
  - `CommandPalette.tsx` 过滤；`PluginsTab.tsx` 隐藏链接；`/lab` 路由关闭时重定向到 `/dashboard`。

## 4. WP2 中继限流修复

- 带有效 `ea-remote-session` 的 `/app/` 请求不受来源限流（会话绑定 `deviceId + epoch`，本身就是授权）；
  配对声明、隧道升级等未配对入口照旧限流。
- 每设备在途请求 8 → 128，全站 256 → 1024（控制者唯一性另由 epoch 保证，这里只限资源）。
- 修好后 `verify:webui:boot` 的「真实 Go 中继」一步从 `LIMITED` 变成完整断言。

## 5. WP3 中继账号登录

### 5.1 服务端

- `serve` 新参数 `-auth-user`、`-auth-password-file`；环境变量 `EA_REMOTE_AUTH_USER`、`EA_REMOTE_AUTH_PASSWORD`。
  只填其一 → 启动报错（不会静默变成开放中继）；都不填 → 不启用登录（自托管个人中继沿用）。
- 口令用标准库 `crypto/pbkdf2`（PBKDF2-HMAC-SHA256，60 万次）散列，不新增 Go 依赖。
- `POST /auth/login`：请求体 ≤ 4 KiB、严格 JSON；成功返回 `{token, expiresAt}`。token 为 32 字节随机、
  只存内存、30 天；按账号失败退避（5 次失败锁 30 秒，逐次翻倍到 15 分钟）；该接口仍受来源限流。
- 启用登录后 `/device` 升级请求必须带 `Authorization: Bearer <token>`，否则 401。
- `/health` 增加 `"auth":"required"|"off"`，桌面端据此决定是否要求登录。
- `/pair`、`/pair/claim`、`/app/*` 不变：手机端仍由一次性二维码授权。

### 5.2 Agent 与桌面端

- `RemoteAgentConfig` 增加 `accountToken`；拨号 `/device` 时带上。收到 401 时输出 `auth` 事件。
- 桌面端账号密码存 keystore（safeStorage），不进明文设置。
- `remote-access-service.ts` 启动 Agent 前先查 `/health`：需要登录而未保存账号 → 错误状态「需要登录中继账号」；
  有账号则登录换 token。收到 `auth` 事件 → 丢掉缓存 token、重新登录一次、重启 Agent。
- 设置「远程访问」区块增加「中继账号」小节（仅当当前中继要求登录时出现）。

## 6. WP4 扫码直连与 P2P 无感切换

### 6.1 配对页免点击

`pair.js` 在链接带配对载荷（即扫码进入）时自动配对；按钮保留给手动粘贴。

### 6.2 中继优先

`allowRelay` 开着时，信令一建立就启用中继（RPC 立刻可用），P2P 在后台继续尝试。`allowRelay=false` 时
仍按原行为：P2P 优先、超时报错。留一个内部常量 `REMOTE_P2P_UPGRADE`，出问题一行退回「只走中继」。

### 6.3 切换握手

两条通道都是有序流（WSS over TCP、ordered DataChannel），所以用「分界帧」保证不乱序：

1. 控制端经 WSS 发 `handover/offer`——这是 WSS 上最后一条上行帧，之后的上行帧先本地暂存。
2. Agent 收到后经 WSS 回 `handover/ready`——这是 WSS 上最后一条下行帧，之后下行只走 DataChannel。
3. 控制端收到 `ready` 后经 DataChannel 发 `handover/go`，并把上行切到 DataChannel，暂存帧依序补发。

握手复用现有的 `signal` 内层消息（仍是端到端加密帧，Relay 不解析）。握手 3 秒没完成 → 关掉 P2P、留在中继。
DataChannel 中途断开 → 控制端经 WSS 发 `handover/fallback`，两端退回中继（与今天「P2P 断开后回退」一致）。

Agent 侧由握手驱动发送通道（新增 `sendMu` 把「加密 + 选通道 + 写出」串行化，顺带消除了原先并发密封可能
乱序的隐患）。

## 7. WP5 实验申请一次性链接

### 7.1 流程

1. 管理员在实验室页点「分享申请页面」→ 桌面端让 Agent 发 `apply.create` → 中继生成申请码并返回载荷 →
   桌面端展示二维码与链接（`<中继>/apply#<base64url(JSON)>`）。
2. 申请人扫码打开中继上的申请页，页面拉取实验目录（勾选「要做的实验」），填写申请人、使用时间等，提交。
3. 中继校验申请码后，经设备隧道把请求转给桌面端的 loopback 网关（固定路径 `/lab-apply/catalog`、
   `/lab-apply/submit`，不能借申请码访问其它路径）；提交成功才消费申请码。
4. 桌面端入库并通知实验室页；管理员在「实验申请」面板里通过 / 退回。

前提：桌面端已开启远程访问并在线。申请内容经中继转发（TLS），页面明示。

### 7.2 数据归属

申请记录存在 `<数据目录>/lab/applications.json`（与台账 `lab.json` 同目录），由主进程的 `applications-service` 原子写，
**不写台账 `lab.json`**——它不是台账数据，不进入台账的变更链。见 ADR 0013。

## 8. 调研结论（DERP / OpenP2P）

两者都不适用，详见[调研文档](../research/2026-12-05-relay-p2p-options.md)。要点：DERP 是给原生客户端用的
加密数据包中继，没有账号密码与按用户隔离，还要求服务器直连公网；OpenP2P 没有浏览器端，完整服务端未开源。
控制端是手机浏览器，能走的只有 WSS 与 WebRTC——所以保留自研中继，把登录、限流、中继优先做进去。

---

## 9. 验证与门禁

| 命令 | 关注点 |
| --- | --- |
| `cd server && go test -race ./... && go vet ./...` | 补丁 3 条、登录、握手、申请码用例 |
| `npm run typecheck` / `lint` / `ipc:contract` | 新增 IPC 的访问策略分类（`satisfies`） |
| `npm test` | 必须走 npm 脚本（私有临时目录 + 泄漏预算） |
| `npm run doc:stats` 后 `doc:check` | 新增 IPC 通道后统计块必变 |
| `npm run verify:remote-access` | 真实浏览器：免点击配对、中继优先、P2P 切换、回落 |
| `npm run verify:webui:boot` | 真实 Go 中继一步应从 `LIMITED` 变为完整通过 |

门禁输出重定向到文件后单独看退出码，不让管道盖住失败。

## 10. 不在本轮范围

- **线上部署**：替换 `ea.qdzwwqd.top` 的中继二进制、在 `relay.env` 配账号、重启服务——需要单独点头。
- **上线提醒**：官方中继一旦开启登录，≤ beta.17 的旧版无法注册设备，需升级并登录后才能继续用远程访问。
- 多账号管理、TURN 的 TCP/TLS 监听。

---

## 11. 实施记录（2026-12-05）

与上文计划的出入，以实现为准：

| 计划 | 实际 | 原因 |
| --- | --- | --- |
| 新增 `ledger.ts` 统一台账读写 | `lab-switch.ts` 的 `requireLabEnabled()` 在各入口逐点拦截 | 见 §3 |
| `remote:login` / `logout` / `account`，策略 `host-admin` | 只有 `remote:login` / `remote:logout`，策略 `native-device` | 账号名与登录状态已在 `remote:status` 里；沿用现有 `remote:*` 的一贯口径，手机 / 局域网页面上既不显示也不能调 |
| `lab:applications` / `decide` 为 `business-write`，`lab:apply-share` 为 `host-admin` | `lab:applications` 为 `public-read`（与读台账同级），`decide` / `delete` 为 `business-write`，`lab:apply-share` 为 `native-device` | 签发链接要经本机的远程访问 Agent，与 `remote:pair` 同级 |
| 新增 `lab:application:delete` 未单列 | 通道名 `lab:application-decide`、`lab:application-delete`、`lab:apply-share`，事件 `lab:applications:changed`（public-read） | 与现有 `lab:*` 命名一致 |
| Agent 侧新增 `sendMu` | 如计划新增 `sendMu`：加密、选通道、写出整体串行化，「写 `ready`」与「翻转通道」在锁内并成一个动作 | 两端两条通道并存时，帧必须按序号写出 |
| 实验室关闭时申请回 410 | 回 409，错误码 `lab_disabled` | 与台账读写被拒时的状态码一致 |

实测（本机，`verify:remote-access` 与 `verify:webui:boot`）：扫码免点击配对约 140–220 ms，P2P 切换约 1.2 s，
经中继 135 个请求全部 200、主进程 32 并发全部放行，申请链接有效期 600 s。

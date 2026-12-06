# 远程访问：访问钥匙、断线自动重连与提速计划

- 日期：2026-12-06
- 性质：实施计划（分三批、三个 PR；中继协议扩展，非架构重写）
- 基线：`origin/main` = `6efb4826`（release 3.3.7-beta.18）
- 关联文档：[调研报告](../research/2026-12-06-remote-access-reliability-and-speed.md)（现象 → 根因 → 修法 → 验证清单，
  含 Cloudflare 线路实测）、[远程访问与 P2P 中继](../REMOTE_ACCESS.md)、[远程访问部署](../REMOTE_ACCESS_DEPLOYMENT.md)、
  [ADR 0013](../decisions/0013-lab-applications-and-relay-login.md)、[ADR 0014](../decisions/0014-remote-access-key-and-resume.md)

---

## 0. 结论

用户的一条反馈拆成三件事，按「先止血、再加能力、再提速」分三批。每批一个 PR；**每批都是先部署中继、再发桌面版**
（旧桌面 + 新中继行为不变；新桌面 + 旧中继时新能力显示「中继版本过旧」，不影响其它功能）。

| 批次 | 内容 | 状态 |
| --- | --- | --- |
| 第 1 批 `fix/remote-heartbeat-deadlock` | 心跳死锁、隧道重连误关、退避归零、本机网关 RST 丢响应、报错残留与中文提示、重连帧序号 | 已实现（本计划的第一个 PR） |
| 第 2 批 `feat/remote-access-key` | 访问钥匙 + 断线自动重连 + 「不抢回」规则 | 已实现（叠在第 1 批上的第二个 PR；定稿见 [ADR 0014](../decisions/0014-remote-access-key-and-resume.md)） |
| 第 3 批 `perf/remote-assets-cache-compress` | 哈希静态资源浏览器缓存 + 电脑端压缩 + 中继放行 + 度量与断言 | 已实现（叠在第 2 批上的第三个 PR；与立项草案的差异见第 3 节，实测见调研报告第六节） |

**不在范围**：每台手机一把钥匙（设备列表；数据结构按可扩展设计，界面先做一把）、中继搬迁、Argo、Cloudflare 大陆机房
（Enterprise + ICP）、控制帧去掉 base64、TURN 的 TCP/TLS 监听（留待拍板）。

---

## 1. 第 1 批：心跳与重连

根因与证据见调研报告 1.1–1.4。改动面：

| 改动 | 文件 | 测试 |
| --- | --- | --- |
| `wsjson.Heartbeat`：独立 goroutine ping，超时 `CloseNow` | `server/internal/wsjson/wsjson.go` | 经下面两条端到端用例覆盖 |
| Agent 读循环只读；心跳超时报「对端不回应」 | `server/internal/agent/agent.go` | `heartbeat_test.go`：跨若干心跳后 `pair.create` 与 `controller.claimed` 仍被处理；中继不回 pong 时几秒内重连 |
| 中继 `/ws` 读循环只读；`deviceHeartbeat` 带超时 | `server/internal/relay/http.go` | `heartbeat_test.go`：跨若干心跳后第二帧仍被路由；不回 pong 的设备被撤下 |
| 隧道重连只关自己会话的控制连接 | `agent.go` `runTunnel` / `closeControlForTunnelRenewal` | `TestStaleTunnelRenewalOnlyClosesItsOwnControl`（变异检查：改回老行为即红） |
| 稳定会话结束后退避归零 | `agent.go` `Run` / `stableSession` | `TestReconnectBackoffResetsAfterStableSession` |
| 小请求一次写完 | `server/internal/tunnel/tunnel.go` `writeGatewayRequest` | `gateway_request_test.go`；`TestApply*` 连跑 60 轮 |
| 状态快照「字段不在 = 没有」 | `src/main/services/remote-access/remote-access-service.ts` | `tests/main/remote-access-service.test.ts`（按 Go 的真实形状） |
| 「正在重连」中文提示 | `src/renderer/lib/remote-status-text.ts`、面板、设置卡、`zh/en.json` | `remote-access-center.test.tsx`、`remote-access-section.test.tsx` |
| 上行序号续号 | `src/renderer/lib/remote-transport.ts` | `remote-transport.test.ts`、`remote-transport-p2p.test.ts`（断开 → 重建通道 → 对端接受） |

---

## 2. 第 2 批：访问钥匙 + 断线自动重连（已实现）

本节记的是**实际落地**的设计。与立项时的草案相比有四处改动，理由见 ADR 0014：

- 手机端不再把钥匙码存进 `localStorage`。长期凭据改成中继发的 HttpOnly Cookie（「记住这台手机」），页面脚本读不到；
  手机端只固定一条公开信息（设备身份公钥）。
- 不做抢占式的 `ClaimRequest.OnlyIfVacant`。改为独立的恢复接口 `POST /app/<id>/resume`，另一台手机的控制通道还连着时回 409，
  自动恢复永远不会把正在用的人挤下去。
- 关闭原因不用「`BindController` 失败时细分字符串」，改为中继主动关闭手机控制通道时带状态码（4001–4005）。
- IPC 定名 `remote:key-create` / `remote:key-show` / `remote:key-revoke`；一次性二维码的界面文案没有改称「临时二维码」。

### 2.1 模型

电脑端生成一把**长期有效**的访问钥匙 = 256 位随机码 + 一对主机 P-256 密钥。材料只在电脑端：主进程存 keystore
（`safeStorage`，键 `ea-remote-access-key-v1`），Agent 经启动配置拿到、只留内存；中继只存码的散列与公钥一半。

- 手机扫一次后长期可连；「作废」后旧钥匙立即失效（要换新的，作废后重新生成）。
- 一次性二维码保留，用于临时分享，路径逐字节不变。
- 仍是每台电脑同一时刻只有一个控制者；新连接照旧提升 epoch、挤掉旧连接。

### 2.2 协议（`server/internal/protocol/protocol.go`、`src/shared/remote-protocol.ts`）

| 增项 | 用途 |
| --- | --- |
| 配对载荷 `Kind: "key"`（`exp` 对钥匙不生效） | 区分钥匙链接与一次性二维码；签名只盖公开字段 `v, relay, deviceId, pub, eph, kind`，不盖码 |
| `ClaimResponse.ViaKey` / `controller.claimed.ViaKey` | 这一会话是凭钥匙建立的：控制通道密钥的派生材料是主机公钥而不是配对码 |
| 控制消息 `key.register` / `key.revoke`（应答 `key.registered` / `error`） | Agent 每次注册后重新登记钥匙（中继重启后靠它恢复） |
| Agent 命令 `key.set` / `key.revoke`，事件 `key`，`RemoteAgentConfig.AccessKey` | 电脑端生成、作废、携带钥匙；二维码内容（载荷）按需回传 |
| `register.Features: ["access-key"]`、`/health` 的 `"accessKey": true` | 中继向 Agent 的能力收敛：旧版桌面端一注册就清掉这台设备的钥匙；旧中继上桌面端标「中继版本过旧」 |

### 2.3 中继（`store.go`、`http.go`）

- 钥匙可反复配对、**不消耗**；每次配对给手机发一枚「记住」令牌（只存散列，每台设备最多 8 枚，180 天，恢复时续期）。
- `POST /app/<id>/resume` 凭记住凭据重新建立会话：409 不抢座、503 电脑离线、401 凭据无效、404 没有这台设备。
- 关闭手机的控制通道时带状态码：4001 被替换、4002 电脑端断开、4003 钥匙作废、4004 电脑离线、4005 会话失效。
- `Revoke("owner")` 只清一次性码、保留钥匙；`key.revoke` 删除钥匙、清空记住的手机，并断开凭它连着的控制者。
- 没有有效会话的**页面导航**（`/app/<id>/…`）回落到恢复页；带有效记住凭据的请求不受未配对入口的限流。

### 2.4 Agent（`agent.go`）

`activate()` 对 `ViaKey` 会话用钥匙的主机私钥派生会话密钥；一次性配对的路径不变。钥匙载荷每个进程只签一次（ECDSA 每次签名结果不同，
二维码上的与中继存的那份必须是同一份）；重复登记同一把钥匙时中继以最新签名为准，记住的手机不受影响。

### 2.5 手机端

- `web/pair.js`：钥匙载荷验签、配对后把设备身份公钥固定下来（`localStorage['ea-remote-pins']`）。
- 新增中继托管的恢复页 `web/resume.html|js`：电脑离线 / 会话失效自动重连（2 秒起退避到 15 秒）；电脑端断开 / 被替换先说明原因、
  等人点「重新连接」；钥匙作废清掉固定的公钥并提示重扫；409 只给「重试」按钮。
- `remote-transport.ts`：`classifyRemoteClose` 把关闭码翻成原因；凭钥匙的会话按主机公钥派生密钥；明文 `controller.revoked` 通知兜底。
- `web-bridge.ts`：连接被中继明确关闭时整页跳到恢复页；重连时握手没成功则带会话 Cookie 发一个 `HEAD`，401 才交给恢复页，
  没网 / 电脑隧道不通照常退避重连。

### 2.6 桌面 UI 与 IPC

手机图标弹层与设置卡各有「访问钥匙」区块（共用的 `useAccessKey` 与 `AccessKeyQr`）：[生成访问钥匙] / [显示二维码 | 收起二维码] /
[复制链接] / [作废]（要点两下）。钥匙二维码摆出来时一次性二维码让位。三个 IPC 归入 `native-device` 能力。

### 2.7 文档与测试

[ADR 0014](../decisions/0014-remote-access-key-and-resume.md)、`REMOTE_ACCESS.md`「访问钥匙与恢复」、`REMOTE_ACCESS_DEPLOYMENT.md`、CHANGELOG。
测试：中继 `access_key_test.go` / `access_key_http_test.go`、Agent `access_key_test.go`、协议与两端共用的密钥派生夹具
（`protocol/kdf_vector_test.go` + `remote-transport.test.ts`）与验签夹具（`web_test.go` + `key-signature.test.cjs`）；
主进程 `remote-access-key.test.ts`、`remote-access-service.test.ts`、`remote-access-handlers.test.ts`；渲染层 transport / bridge / 面板 / 设置卡。
`verify:remote-access` 探针加第四幕：钥匙扫码被记住 → 连着时恢复 409 → 电脑端进程被杀后自动恢复 → 电脑端断开不自动重连 → 作废钥匙彻底失效。
变异检查 31 条全杀（其中 3 条测试是照着变异结果补强的，1 处测试助手的时序竞态顺手修掉）。

---

## 3. 第 3 批：缓存与压缩（已实现）

立项草案：

| 改动 | 文件 |
| --- | --- |
| 远程面下带内容哈希的静态资源（vite `assets/*-[hash].*`）返回 `Cache-Control: private, max-age=31536000, immutable`；HTML / API / 上传下载仍 `no-store` | `src/main/services/webui/gateway.ts` `serveStatic`、`security.ts` |
| 反向代理不再强制 `Accept-Encoding: identity`，透传浏览器的 `Accept-Encoding` 与上游的 `Content-Encoding` / `Vary`；只对 immutable 响应放行缓存头 | `server/internal/relay/http.go` `newAppProxy`；核对 `tunnel.ScrubRequest` 不剥这些头 |
| 压缩（js / css / json / html / svg ≥ 1 KiB，brotli 或 gzip；静态资源压缩一次并内存缓存） | 新增 `src/main/services/webui/compression.ts`，仅 `surface: 'remote-web'` 启用 |
| 度量：首屏请求数、传输字节、压缩后字节，改前改后写进调研报告 | `verify:webui:boot` 真实中继一步 |

与草案的差异（定稿）：

- **前提更正**：草案写「界面不压缩地经境外重拉」。线上实测 Cloudflare 本来就压缩 `no-store` 的响应，没压的只有「电脑 → 中继」这一段
  （中继把 `Accept-Encoding` 改成了 `identity`）。所以压缩在电脑端做才省在最窄的一段，手机到 Cloudflare 那段不变。
- **只有带哈希的资源缓存，判据是文件名的形状**；单页应用路由回退到的 `index.html`、没带哈希的文件、连接中心 `/im/*` 一律 `no-store`。
- **中继是最后一道闸**：路径是哈希资源且电脑端明确说 `private` + `immutable` + `max-age` ≥ 1 天才放行，否则 `no-store`
  （带 `public` 的、矛盾写法的都拒）。两边版本不一致时不会出现「只缓存了一半」。顺手修掉 `Cache-Control` 两份并列的问题。
- **压缩模块叫 `static-assets.ts`**（不是草案里的 `compression.ts`），缓存头的判定与压缩放在一起：brotli 第 6 档 / gzip 第 6 档，
  不小于 1 KiB，带 `Vary`，结果按「文件 + 编码」留在内存里。字体、图片、音视频不压；压不小原样发。
- **度量做成了断言**：首次打开有带哈希的资源且压缩后不到解码后的六成；同一会话再开一个窗口打开应用，带哈希的资源全部来自浏览器缓存；
  应用文档 / 脚本 / 字体的 `Cache-Control` 恰好一份，脚本带 `br`、字体不带。
- **度量本身踩的坑**：同一个窗口里 `loadURL(带 # 的一模一样的地址)` 是同文档导航，页面不会重新加载——第一版「第二次加载」量的是同一份
  页面。改成同一会话新开窗口后才量到真实的 46 / 46 命中。详见调研报告 6.4。
- **测试**：Go 6 组（`asset_cache_test.go`：`Accept-Encoding` 透传、压缩正文原样、只有哈希资源可缓存、502 不缓存、三个判定函数）；
  网关 16 例（`webui-gateway-static-assets.test.ts`：缓存头单值、`no-store` 范围、安全头、HEAD、br / gzip 解码一致、协商回退、字体与小文件、
  压不小、文档与 JSON、压缩结果留存、文件变了重压、局域网面不变、纯函数）。变异检查 37 条全杀（35 条单元级 + 2 条探针级）。
- **实测**：首次打开线上 1,757,516 → 576,853 字节（−67%）；再打开带哈希的资源 46 / 46 来自浏览器缓存、传输 0 字节。

---

## 4. 兼容与部署顺序

1. 合并 PR（触发 beta 发版）之前先把对应的中继二进制部署到线上：旧桌面 + 新中继行为不变。
2. 每批中继重启一次（在线手机断几秒；第 2 批起凭钥匙配对过的手机会自动恢复）。
3. 新桌面 + 旧中继：钥匙功能显示「中继版本过旧」；第 1 批的修复在 Agent 侧不依赖中继；第 3 批的缓存头由中继把关，中继没更新时一律还是 `no-store`。
4. 仓库的 CI / CodeQL / Dependency Review 只对目标为 `main` 的 PR 触发：叠在上一个分支上的 PR 在改指到 `main` 之前不会跑这些工作流
   （只有 Labeler 与 privacy-gate）。前一批合并（squash）后，下一批要变基、把目标改指到 `main`、再推一次才会跑 CI。

**合并、部署线上中继、拿开发构建连线上中继联调，都要用户先点头。**

---

## 5. 门禁

- Go：`cd server && go test -race ./... && go vet ./...`（新测试先红后绿）。
- 每批：`npm run verify:remote-access`、`npm run verify:webui:boot`、`npm test`（改动的渲染层测试另用
  `EA_SLOW_SCHEDULER_DELAY_MS=60` 各跑几遍）、`npm run typecheck`、`npm run lint`、`npm run ipc:contract`、
  `npm run test:drift:check`、`npm run doc:check`（新增文件后先 `npm run doc:stats`）。门禁输出重定向到文件再看退出码。
- 真机：按调研报告第四、五、七节的手动清单逐项记录。

---

## 6. 待用户拍板的线路动作

| 事项 | 说明 |
| --- | --- |
| 中继搬到线路更好的机房 | 香港到大陆约 30–60 ms、美西约 150–250 ms，是唯一能根本降低延迟的办法；要花钱，且需先用测试 IP 验证去回程 |
| VPS 的 Nginx 加备用端口监听 | 仅为验证「运营商对 443 限速」的个例；本机实测各端口握手耗时一致，预期收益为零 |
| Cloudflare 面板确认 HTTP/3 | 本机实测 `alt-svc: h3` 已在，通常无需操作 |
| TURN 的 TCP/TLS 监听 | 治校园网封 UDP，让 RPC 走 P2P/TURN 而不经 Cloudflare；要在 VPS 上另开 TCP 端口 |

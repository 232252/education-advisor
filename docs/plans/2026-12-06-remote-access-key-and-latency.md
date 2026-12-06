# 远程访问：访问钥匙、断线自动重连与提速计划

- 日期：2026-12-06
- 性质：实施计划（分三批、三个 PR；中继协议扩展，非架构重写）
- 基线：`origin/main` = `6efb4826`（release 3.3.7-beta.18）
- 关联文档：[调研报告](../research/2026-12-06-remote-access-reliability-and-speed.md)（现象 → 根因 → 修法 → 验证清单，
  含 Cloudflare 线路实测）、[远程访问与 P2P 中继](../REMOTE_ACCESS.md)、[远程访问部署](../REMOTE_ACCESS_DEPLOYMENT.md)、
  [ADR 0013](../decisions/0013-lab-applications-and-relay-login.md)

---

## 0. 结论

用户的一条反馈拆成三件事，按「先止血、再加能力、再提速」分三批。每批一个 PR；**每批都是先部署中继、再发桌面版**
（旧桌面 + 新中继行为不变；新桌面 + 旧中继时新能力显示「中继版本过旧」，不影响其它功能）。

| 批次 | 内容 | 状态 |
| --- | --- | --- |
| 第 1 批 `fix/remote-heartbeat-deadlock` | 心跳死锁、隧道重连误关、退避归零、本机网关 RST 丢响应、报错残留与中文提示、重连帧序号 | 已实现（本计划的第一个 PR） |
| 第 2 批 | 访问钥匙 + 断线自动重连 + 「不抢回」规则 | 待做 |
| 第 3 批 | 哈希静态资源浏览器缓存 + 中继链路压缩 + 首屏字节量度量 | 待做 |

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

## 2. 第 2 批：访问钥匙 + 断线自动重连

### 2.1 模型

电脑端生成一把**长期有效**的访问钥匙 = 256 位随机码 K + 一对主机 ECDH 密钥（P-256）。私钥材料存 keystore
（`safeStorage`，沿用 `device-identity.ts` 的做法，键 `ea-remote-access-key-v1`），Agent 启动时经 stdin 配置拿到。

- 手机扫一次后长期可连；「作废」或「重新生成」后旧钥匙立即失效。
- 一次性二维码保留，用于临时分享（界面改称「临时二维码」）。
- 仍是每台电脑同一时刻只有一个控制者；新连接照旧提升 epoch、挤掉旧连接。

### 2.2 协议（`server/internal/protocol/protocol.go`、`src/shared/remote-protocol.ts`）

| 增项 | 用途 |
| --- | --- |
| 配对载荷 `Kind: "key"` | 区分钥匙链接与一次性二维码；`exp` 对钥匙不生效 |
| `ClaimRequest.OnlyIfVacant` | 已有控制者时回 409，防两台设备互相抢回 |
| `ClaimResponse.ViaKey` / `controller.claimed.ViaKey` | 告诉手机与 Agent 这一会话是凭钥匙建立的 |
| 控制消息 `key.register` / `key.revoke` | Agent 每次注册后重新登记钥匙（中继只存散列，内存即可，中继重启自动恢复） |
| Agent 命令 `key.create` / `key.revoke`、`RemoteAgentConfig.AccessKey` | 电脑端生成、作废、携带钥匙 |

### 2.3 中继（`store.go`、`http.go`）

- `Claim` 支持钥匙码且**不删除**；`OnlyIfVacant` 时已有控制者返回 `ErrBusy`（HTTP 409）。
- 记录 `epochReason`（claimed / device-offline / expired / owner / key-revoked）；`BindController` 失败时的关闭原因细分为
  `superseded` / `revoked` / `key-revoked` / `host-offline` / `expired` / `offline`。
- `Revoke("owner")` 只清一次性码、保留钥匙；`key.revoke` 删除钥匙并挤掉凭它建立的控制者（原因 `key-revoked`）。

### 2.4 Agent（`agent.go`）

`activate()` 对 `ViaKey` 会话用钥匙的码与主机私钥派生会话密钥（不消耗）；一次性配对的路径不变。

### 2.5 手机端

- `web/pair.js`：钥匙载荷在抹掉 fragment 之前存入 `localStorage`。
- 新增中继托管页 `web/resume.html|js`：对 `/app/<id>/` 的页面导航在会话无效或带 `?reconnect=1` 时返回它，自动用钥匙
  重新配对（设备离线则退避重试并显示「正在等待电脑上线」；409 显示「另一台设备正在控制」；钥匙作废则清除并提示重扫）。
- `remote-transport.ts` 按关闭原因区分「可自动恢复」与「终止」：被替换、被电脑端断开的不自动重连，后者给手动「重新连接」按钮。
- `web-bridge.ts` 在远程页面缺少会话时转入恢复流程；重连带次数上限防循环。

### 2.6 桌面 UI 与 IPC

「访问钥匙」区块（[生成访问钥匙] [显示二维码] [复制链接] [作废]），生成时提示「持有这把钥匙的手机可随时连接，请只扫给
自己的手机」。新 IPC `remote:keyCreate` / `remote:keyQr` / `remote:keyRevoke`，归入 `native-device` 能力。

### 2.7 文档与测试

ADR `docs/decisions/0014-…`（记录对 2026-12-02「二维码即一次性授权」的修订）、`REMOTE_ACCESS.md`、
`REMOTE_ACCESS_DEPLOYMENT.md`、CHANGELOG。测试：`store_test.go` / `http_test.go`（钥匙多次配对、`OnlyIfVacant`、原因码、
作废）、`agent_test.go`、`tests/main/remote-access-*.test.ts`、两个渲染层用例文件、`remote-transport-p2p.test.ts`；
`verify:remote-access` 探针加三幕（断开 Agent 控制连接 → 手机自动恢复；电脑端断开 → 不自动重连；作废钥匙 → 提示重扫）。

---

## 3. 第 3 批：缓存与压缩

| 改动 | 文件 |
| --- | --- |
| 远程面下带内容哈希的静态资源（vite `assets/*-[hash].*`）返回 `Cache-Control: private, max-age=31536000, immutable`；HTML / API / 上传下载仍 `no-store` | `src/main/services/webui/gateway.ts` `serveStatic`、`security.ts` |
| 反向代理不再强制 `Accept-Encoding: identity`，透传浏览器的 `Accept-Encoding` 与上游的 `Content-Encoding` / `Vary`；只对 immutable 响应放行缓存头 | `server/internal/relay/http.go` `newAppProxy`；核对 `tunnel.ScrubRequest` 不剥这些头 |
| 压缩（js / css / json / html / svg ≥ 1 KiB，brotli 或 gzip；静态资源压缩一次并内存缓存） | 新增 `src/main/services/webui/compression.ts`，仅 `surface: 'remote-web'` 启用 |
| 度量：首屏请求数、传输字节、压缩后字节，改前改后写进调研报告 | `verify:webui:boot` 真实中继一步 |

---

## 4. 兼容与部署顺序

1. 合并 PR（触发 beta 发版）之前先把对应的中继二进制部署到线上：旧桌面 + 新中继行为不变。
2. 每批中继重启一次（在线手机断几秒；第 2 批起会自动恢复）。
3. 新桌面 + 旧中继：钥匙功能显示「中继版本过旧」；第 1 批的修复在 Agent 侧不依赖中继。

**合并、部署线上中继、拿开发构建连线上中继联调，都要用户先点头。**

---

## 5. 门禁

- Go：`cd server && go test -race ./... && go vet ./...`（新测试先红后绿）。
- 每批：`npm run verify:remote-access`、`npm run verify:webui:boot`、`npm test`（改动的渲染层测试另用
  `EA_SLOW_SCHEDULER_DELAY_MS=60` 各跑几遍）、`npm run typecheck`、`npm run lint`、`npm run ipc:contract`、
  `npm run test:drift:check`、`npm run doc:check`（新增文件后先 `npm run doc:stats`）。门禁输出重定向到文件再看退出码。
- 真机：按调研报告第四节的手动清单逐项记录。

---

## 6. 待用户拍板的线路动作

| 事项 | 说明 |
| --- | --- |
| 中继搬到线路更好的机房 | 香港到大陆约 30–60 ms、美西约 150–250 ms，是唯一能根本降低延迟的办法；要花钱，且需先用测试 IP 验证去回程 |
| VPS 的 Nginx 加备用端口监听 | 仅为验证「运营商对 443 限速」的个例；本机实测各端口握手耗时一致，预期收益为零 |
| Cloudflare 面板确认 HTTP/3 | 本机实测 `alt-svc: h3` 已在，通常无需操作 |
| TURN 的 TCP/TLS 监听 | 治校园网封 UDP，让 RPC 走 P2P/TURN 而不经 Cloudflare；要在 VPS 上另开 TCP 端口 |

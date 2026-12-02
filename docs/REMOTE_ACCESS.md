# 远程访问与 P2P 中继

## 目标与边界

- 一个 Go 中继同时服务多台桌面端；每台桌面端同一时刻只有一个控制者。
- 所有者在桌面端明确同意后才生成二维码。二维码短时、一次性、使用后自动轮换。
- 新控制者使用当前二维码时提升会话 `epoch`，旧会话、信令和 DataChannel 立即失效。
- 控制通道优先 WebRTC DataChannel，失败后回退 TURN，再回退 WSS 中继。
- 页面、上传下载和 `/im/*` 首版走 HTTPS/WS 中继；核心 RPC 才走 P2P。
- 不暴露 Internal Host、owner token、`host`/`web-admin` principal 或 native 通道。

默认入口为 `https://ea.qdzwwqd.top/pair` 与 `https://ea.qdzwwqd.top/app/<deviceId>/`。
官网根域与下载 API 保持不变。Cloudflare 只加速配对、信令和 WSS 中继；WebRTC DataChannel 与 TURN 不经过 Cloudflare。

## 组件

```text
Browser --HTTPS/WSS--> Cloudflare --> cloudflared --> Go Relay
   |                                          |
   +---------- WebRTC DataChannel ---------- Go Agent
                                              |
                                              +--> loopback remote-web gateway
```

- `ea-remote serve`：多设备注册、配对、控制者租约、信令、TURN、HTTP/WS 隧道。
- `ea-remote agent`：桌面侧 Agent，连接 Relay、协商 P2P、访问 loopback 网关。
- Electron：保管设备私钥，启停 Agent，展示二维码与控制者状态。
- Browser：复用现有 WebUI，仅把 `/ws` 替换为 P2P/WS transport。

## 设备身份

- Electron 生成 P-256 设备密钥，私钥由 `safeStorage` 保管。
- Agent 通过 stdin 接收中心地址、loopback 网关地址、桥接 token 和设备私钥。
- Relay 保存设备公钥；重连时发送随机 nonce，Agent 使用设备私钥签名。
- `deviceId = base64url(SHA256("ea-remote-device-v1\0" + SPKI))` 的前 32 字节。

## 配对与密钥协商

二维码内容为 base64url(JSON)：

```json
{
  "v": 1,
  "relay": "https://ea.qdzwwqd.top",
  "deviceId": "...",
  "pub": "base64url SPKI",
  "eph": "base64url SPKI",
  "sig": "base64url ECDSA-SHA256",
  "code": "128-bit random",
  "exp": 1760000000
}
```

签名原文是 `v, relay, deviceId, pub, eph, code, exp` 字段按该顺序序列化的 JSON（不包含 `sig` 本身）。
`sig` 为 base64url 编码的 ECDSA-SHA256 ASN.1 DER；配对页在 WebCrypto 验证前转换为 P-1363 `r || s`。
浏览器验证设备签名后生成自己的临时 P-256 密钥，把公钥与 pairing code 提交给
`POST /pair/claim`。Relay 原子消费 code、提升 epoch、返回设备公钥与 host 临时公钥。
双方使用 ECDH + HKDF-SHA256 派生控制通道 AES-GCM 密钥：

```text
salt = SHA256("ea-remote-v1\0" + deviceId + "\0" + epoch + "\0" + code)
info = "ea-remote-control-v1"
```

安全帧：

```json
{
  "v": 1,
  "epoch": 1,
  "seq": 1,
  "dir": "c2d",
  "iv": "base64url 12-byte nonce",
  "data": "base64url AES-256-GCM ciphertext+tag"
}
```

`seq` 按方向单调递增；接收方拒绝重复序号。内层明文为 `rpc`（原始 WebUI WS 文本帧）
或 `signal`（SDP/ICE JSON）。Relay 不解析内层业务内容。

## 页面与文件中继

- 浏览器访问 `/app/<deviceId>/`，Relay 按当前会话反向代理到对应 Agent。
- Agent 与 Relay 之间使用独立 WSS 隧道，隧道内运行 `smux`；每个 HTTP/WS 连接一个 stream。
- Agent 在 loopback 请求中注入临时桥接 Authorization，移除访客自带的凭据。
- 远程网关固定 `surface: remote-web`、`principal: teacher`，只监听 `127.0.0.1`。
- HTML、API、上传下载禁止共享缓存；静态哈希资源是否缓存需显式配置。

## 安全与隐私

- 控制通道：P2P 使用 DTLS；WSS 回退使用上述应用层加密。
- 页面、文件和 `/im/*` 仍是 TLS 中继，服务端理论上可读取，UI 必须明示。
- Cookie：`HttpOnly; Secure; SameSite=Strict`，绑定 `deviceId + epoch`，默认 12 小时。
- 不记录 pairing code、token、私钥或业务内容；二维码使用 URL fragment，使用后清除。
- 所有 WS 限制帧大小、连接数、心跳与速率；旧 epoch 的帧一律拒绝。

## 部署

推荐 VPS 上运行 `cloudflared` 与 `ea-remote serve`，Go 服务只绑定 loopback。
TURN 使用 Go 内嵌 Pion TURN，需要公网 UDP 3478 与中继端口；无法开放 UDP 时直接回退 WSS。
自托管服务器也可使用 Go ACME/TLS，不经过 Cloudflare。

## 验收

1. 两台桌面端同时接入，设备间路由隔离。
2. 第二控制者挤掉第一控制者，旧连接不能重连抢回。
3. P2P、TURN、WSS 三条路径可观测且自动回退。
4. Internal Host/native 通道不可达；二维码与令牌不进日志。
5. 官网、下载页、Releases API 与现有局域网 WebUI 无回归。

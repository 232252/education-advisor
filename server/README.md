# ea-remote Go Relay / Agent

本目录是远程访问 MVP 的 Go 实现，wire contract 与 `docs/REMOTE_ACCESS.md`、`src/shared/remote-protocol.ts` 对齐。只修改现有 WebUI 的传输层：页面、API、上传下载和 `/im/*` 经 HTTPS/WSS + smux 中继；核心 RPC 优先 WebRTC DataChannel，TURN 和 WSS 作为回退。

## 构建与测试

需要 Go 1.26。

```sh
cd server
go mod download
go test -race ./...
go vet ./...
go build -o ea-remote ./cmd/ea-remote
```

Windows 使用 `go build -o ea-remote.exe ./cmd/ea-remote`。依赖版本锁定在 `go.mod` / `go.sum`，核心组件为 coder/websocket、xtaci/smux、pion/webrtc、pion/turn。

测试覆盖：128-bit pairing code 并发原子消费、第二控制者挤占、epoch/cookie/设备隔离、设备与二维码签名失败、secure frame 加解密/AAD/seq 防重放、allowRelay 策略、smux HTTP 头注入与剥离、Content-Length/Origin/Host、Node chunked GET/POST 响应、WebSocket upgrade 往返、Pion DataChannel 回环、POST 上传路由。

## 本地开发

生产环境不允许明文 HTTP。只有监听 loopback 且显式指定 `-dev-http` 时才允许 HTTP：

```sh
go run ./cmd/ea-remote serve \
  -addr 127.0.0.1:8080 \
  -public-url http://127.0.0.1:8080 \
  -data-dir ./.dev-data \
  -dev-http
```

此模式不启用 TURN；同网段设备仍可进行 P2P，失败时回退 WSS。浏览器打开 `http://127.0.0.1:8080/pair`。开发 HTTP 的会话 Cookie 不设置 `Secure`；HTTPS 部署始终设置 `HttpOnly; Secure; SameSite=Strict`。

Agent 第一行 stdin 必须是 `RemoteAgentConfig` JSON，随后每行一个 `RemoteAgentCommand` JSON。stdout 每行一个 `RemoteAgentEvent` JSON。私钥为 base64url PKCS#8 或 SEC1 P-256 密钥（也接受 PEM）；`bridgeToken` 是 loopback remote-web gateway 的临时桥接 token。

```text
{"relayUrl":"http://127.0.0.1:8080","gatewayUrl":"http://127.0.0.1:8787","bridgeToken":"<bridge-token>","devicePrivateKey":"<base64url-pkcs8>","deviceName":"教室电脑","allowRelay":true}
{"type":"pair.create","requestId":"pair-1"}
{"type":"revoke"}
{"type":"shutdown"}
```

Agent 收到 `pairing.created` 确认后才输出二维码。配对码有效期 120 秒、仅能消费一次；新 claim 提升 epoch 并关闭旧控制器。`allowRelay:false` 只禁止 RPC 使用 WSS 回退，SDP/ICE 信令仍通过认证 WSS 传输，因此 P2P/TURN 仍可建立。

排查 Agent 隧道生命周期时可设置 `EA_REMOTE_AGENT_DEBUG=1`。调试仅写通用 stderr 状态（注册、dial、smux 建立/关闭、AcceptStream 错误），不输出 ticket、token 或私钥。隧道 dial 结果具有歧义，Agent 不会重复使用一次性 ticket，而是重连控制通道获取新 ticket。

## 生产部署

推荐在 VPS 上运行 `cloudflared` 和本服务。服务可只监听 loopback，由 Cloudflare 提供公网 TLS；此时仍需显式允许这条本地明文链路：

```sh
EA_REMOTE_TURN_SECRET='<long-random-secret>' \
./ea-remote serve \
  -addr 127.0.0.1:8080 \
  -public-url https://ea.qdzwwqd.top \
  -data-dir /var/lib/ea-remote \
  -dev-http \
  -turn \
  -turn-listen :3478 \
  -turn-public-ip <VPS公网IP> \
  -turn-port-min 49160 \
  -turn-port-max 49200
```

- 不要把 Cloudflare 域名当作 `-turn-public-ip`；TURN 必须广播 VPS 的真实公网 IP。
- `EA_REMOTE_TURN_SECRET` 优先于 `-turn-secret`，避免 secret 出现在 systemd 命令行。也可用 `-turn-secret`，但不推荐。
- 内嵌 TURN 为 Pion TURN over UDP，端口：TCP `8080`（或 Cloudflare 本地端口）、UDP `3478`、UDP `49160-49200`。防火墙须放行这些 TURN 端口。
- Cookie 签名密钥默认每次启动随机生成，重启会使旧会话失效。生产可通过 `-cookie-secret-file` 读取至少 32 字节的持久 secret。
- 自托管 TLS 可不使用 Cloudflare：

```sh
./ea-remote serve \
  -addr 0.0.0.0:8443 \
  -public-url https://remote.example.com \
  -data-dir /var/lib/ea-remote \
  -tls-cert /etc/ea-remote/fullchain.pem \
  -tls-key /etc/ea-remote/privkey.pem
```

可重复使用 `-stun stun:stun.example.com:3478` 和 `-external-turn turn:turn.example.com:3478?transport=udp`。外置 TURN 同样使用 `EA_REMOTE_TURN_SECRET` 生成一小时 TURN REST 凭证。

## 端口与路由

| 端口/路径 | 用途 |
| --- | --- |
| `8080` | HTTPS/HTTP Relay；`/health`、`/pair`、`/pair/claim` |
| `/app/<deviceId>/*` | 绑定 device + epoch 的页面/API/文件反向代理 |
| `/app/<deviceId>/ws` | 访客 WSS，opaque secure frame |
| `/device` | Agent 注册、nonce challenge、proof、配对与控制 WSS |
| `/device/tunnel` | 独立 WSS，一次性 ticket 认证，内部运行 smux |
| UDP `3478` | 内嵌 TURN |
| UDP `49160-49200` | TURN 中继端口 |
| loopback gateway | 由配置的 `gatewayUrl` 决定，仅本机可达 |

## 安全与已知限制

- Origin 精确匹配；设备与隧道连接可无 Origin，但带 Origin 时必须匹配。所有业务 WS 限制帧大小、连接数、速率与心跳。
- Relay 只保存设备 P-256 SPKI 公钥和配对 code hash；活动 epoch、controller、ticket 在内存中。配对 code、token、私钥和业务内容不写日志。
- Agent 将本地请求 Host 重写为 loopback gateway 地址，保留中心 Origin；注入 `Authorization: Bearer <bridgeToken>`，剥离访客 Authorization/Cookie/X-EA-Token。
- 页面与文件仍是 TLS 中继，Relay 理论上可读取；只有 secure frame 内的 RPC/signal 是端到端加密。单个 secure frame 上限 1 MiB，大文件应走 HTTP/smux 隧道而不是 RPC。
- 内嵌 TURN MVP 仅提供 UDP；TCP/TLS TURN 需使用外置服务。P2P/TURN/WSS 由 ICE 与 DataChannel 状态自动选择，Agent status 与 renderer 的 remote transport 可观察模式。Relay 不向页面注入脚本，也不全局替换 `WebSocket`。
- 自动化测试包含真实 Pion DataChannel 回环与 smux WebSocket upgrade；`npm run verify:remote-access` 额外用真实 Electron 浏览器验证二维码、P2P RPC、控制者挤占与 WSS 回退。真实公网 TURN 与 Cloudflare 部署仍需按 `docs/REMOTE_ACCESS.md` 验收。

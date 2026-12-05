# ea-remote Go Relay / Agent

本目录是远程访问 MVP 的 Go 实现，wire contract 与 `docs/REMOTE_ACCESS.md`、`src/shared/remote-protocol.ts` 对齐。只修改现有 WebUI 的传输层：页面、API、上传下载和 `/im/*` 经 HTTPS/WSS + smux 中继；核心 RPC 扫码后先走 WSS 中继立即可用，WebRTC DataChannel 打通后无感切换，TURN 与 WSS 作为兜底。中继可以开启账号登录（只有电脑端登录），并提供实验申请一次性链接。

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

测试覆盖：128-bit pairing code 并发原子消费、第二控制者挤占、epoch/cookie/设备隔离、设备与二维码签名失败、secure frame 加解密/AAD/seq 防重放、allowRelay 策略、smux HTTP 头注入与剥离、Content-Length/Origin/Host、Node chunked GET/POST 响应、WebSocket upgrade 往返、Pion DataChannel 回环、POST 上传路由；以及账号登录（PBKDF2 口令、失败退避、半配置拒绝启动、`/device` 401）、已配对流量免限流、实验申请码（一次性 / 过期 / 离线保留 / 每设备上限 / 经隧道只到固定路径）、中继 → P2P 的切换握手（分界帧、真实 DataChannel、并发发送序号）。

## 本地开发

生产环境不允许明文 HTTP。只有监听 loopback 且显式指定 `-dev-http` 时才允许 HTTP：

```sh
go run ./cmd/ea-remote serve \
  -addr 127.0.0.1:8080 \
  -public-url http://127.0.0.1:8080 \
  -data-dir ./.dev-data \
  -dev-http
```

此模式不启用 TURN；同网段设备仍可进行 P2P。扫码后连接先经 WSS 中继立即可用，DataChannel 打通后无感切换。浏览器打开 `http://127.0.0.1:8080/pair`。开发 HTTP 的会话 Cookie 不设置 `Secure`；HTTPS 部署始终设置 `HttpOnly; Secure; SameSite=Strict`。

本机联调账号登录：加 `-auth-user admin -auth-password-file <口令文件>`（口令至少 8 字节），`GET /health` 应返回 `"auth":"required"`。

Agent 第一行 stdin 必须是 `RemoteAgentConfig` JSON，随后每行一个 `RemoteAgentCommand` JSON。stdout 每行一个 `RemoteAgentEvent` JSON。私钥为 base64url PKCS#8 或 SEC1 P-256 密钥（也接受 PEM）；`bridgeToken` 是 loopback remote-web gateway 的临时桥接 token；中继开启登录时还要带 `accountToken`（桌面端用 `POST /auth/login` 换来）。

```text
{"relayUrl":"http://127.0.0.1:8080","gatewayUrl":"http://127.0.0.1:8787","bridgeToken":"<bridge-token>","devicePrivateKey":"<base64url-pkcs8>","deviceName":"教室电脑","allowRelay":true}
{"type":"pair.create","requestId":"pair-1"}
{"type":"apply.create","requestId":"apply-1"}
{"type":"revoke"}
{"type":"shutdown"}
```

Agent 收到 `pairing.created` 确认后才输出二维码。配对码有效期 120 秒、仅能消费一次；新 claim 提升 epoch 并关闭旧控制器。`allowRelay:false` 只禁止 RPC 使用 WSS 回退，SDP/ICE 信令仍通过认证 WSS 传输，因此 P2P/TURN 仍可建立。`apply.create` 让中继签发一个实验申请一次性链接（10 分钟、成功提交一次即作废），载荷在 `apply` 事件里回来。注册被中继以 401 拒绝（没登录或 token 失效）时输出 `auth` 事件，由桌面端重新登录。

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

开启账号登录：`-auth-user <账号> -auth-password-file <口令文件>`（或 `EA_REMOTE_AUTH_USER` / `EA_REMOTE_AUTH_PASSWORD`）。两者必须同时给，
只给其一启动即报错。开启后桌面端注册设备必须带登录 token，手机端不受影响；部署步骤与上线提醒见 `docs/REMOTE_ACCESS_DEPLOYMENT.md`。

## 端口与路由

| 端口/路径 | 用途 |
| --- | --- |
| `8080` | HTTPS/HTTP Relay；`/health`、`/pair`、`/pair/claim` |
| `/auth/login` | 电脑端账号登录：`POST {username,password}` → `{token,expiresAt}`（仅在开启登录时存在） |
| `/app/<deviceId>/*` | 绑定 device + epoch 的页面/API/文件反向代理 |
| `/app/<deviceId>/ws` | 访客 WSS，opaque secure frame |
| `/device` | Agent 注册、nonce challenge、proof、配对与控制 WSS（开启登录时必须带账号 token） |
| `/device/tunnel` | 独立 WSS，一次性 ticket 认证，内部运行 smux |
| `/apply`、`/apply.js`、`/apply.css` | 实验申请页（入口页，免登录） |
| `/apply/catalog`、`/apply/submit` | 申请页接口：校验一次性申请码后，经设备隧道只代理到固定的 `/lab-apply/*` 路径 |
| UDP `3478` | 内嵌 TURN |
| UDP `49160-49200` | TURN 中继端口 |
| loopback gateway | 由配置的 `gatewayUrl` 决定，仅本机可达 |

限流：未配对入口（配对声明、隧道升级、登录接口等）按来源地址限流；带有效 `ea-remote-session` 的 `/app/` 请求不按来源限流，每设备在途请求上限 128、全站 1024。

## 安全与已知限制

- Origin 精确匹配；设备与隧道连接可无 Origin，但带 Origin 时必须匹配。所有业务 WS 限制帧大小、连接数、速率与心跳。
- Relay 只保存设备 P-256 SPKI 公钥和配对 code hash；活动 epoch、controller、ticket 在内存中。配对 code、申请码 hash、账号 token hash 同理；配对 code、申请码、账号口令、token、私钥和业务内容不写日志。
- 账号口令只以 PBKDF2-HMAC-SHA256（60 万次，标准库 `crypto/pbkdf2`）派生键的形式留在内存；登录失败按账号退避（5 次锁 30 秒起，翻倍到 15 分钟）。登录接口不跟随重定向、请求体上限 4 KiB。
- Agent 将本地请求 Host 重写为 loopback gateway 地址，保留中心 Origin；注入 `Authorization: Bearer <bridgeToken>`，剥离访客 Authorization/Cookie/X-EA-Token。
- 页面与文件仍是 TLS 中继，Relay 理论上可读取；只有 secure frame 内的 RPC/signal 是端到端加密。单个 secure frame 上限 1 MiB，大文件应走 HTTP/smux 隧道而不是 RPC。
- 中继优先时的无感切换靠分界帧握手（`handover` 的 `offer` / `ready` / `go` / `fallback`）：WSS 与 ordered DataChannel 各自有序，握手保证跨通道不乱序，接收端严格递增的序号校验不必放宽。
- 内嵌 TURN MVP 仅提供 UDP；TCP/TLS TURN 需使用外置服务。P2P/TURN/WSS 由 ICE 与 DataChannel 状态加握手驱动，Agent status 与 renderer 的 remote transport 可观察模式。Relay 不向页面注入脚本，也不全局替换 `WebSocket`。
- 自动化测试包含真实 Pion DataChannel 回环与 smux WebSocket upgrade；`npm run verify:remote-access` 额外用真实 Electron 浏览器验证扫码免点击、中继优先与 P2P 无感切换、控制者挤占、无 WebRTC 环境留在中继、账号登录与一次性实验申请链接。真实公网 TURN 与 Cloudflare 部署仍需按 `docs/REMOTE_ACCESS.md` 验收。

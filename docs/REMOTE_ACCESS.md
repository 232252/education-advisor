# 远程访问与 P2P 中继

## 目标与边界

- 一个 Go 中继同时服务多台桌面端；每台桌面端同一时刻只有一个控制者。
- 所有者在桌面端明确同意后才生成二维码。二维码短时、一次性、使用后自动轮换。
- 新控制者使用当前二维码时提升会话 `epoch`，旧会话、信令和 DataChannel 立即失效。
- 控制通道优先 WebRTC DataChannel，失败后回退 TURN，再回退 WSS 中继。
- 页面、上传下载和 `/im/*` 首版走 HTTPS/WS 中继；核心 RPC 才走 P2P。
- 不暴露 Internal Host、owner token、`host`/`web-admin` principal 或 native 通道。

默认入口为 `https://ea.qdzwwqd.top/pair` 与 `https://ea.qdzwwqd.top/app/<deviceId>/`。
官网根域与下载 API 保持不变。线上拓扑是 Cloudflare → VPS Nginx（80/443）→ Go Relay（`127.0.0.1:8080`），
不再经过 cloudflared 隧道。Cloudflare 只承载配对、信令和 WSS 中继；WebRTC DataChannel 与 TURN 不经过 Cloudflare。
中继没有根路径路由，`https://ea.qdzwwqd.top/` 返回 404 属正常，配对页在 `/pair`。

## 组件

```text
Browser --HTTPS/WSS--> Cloudflare --> VPS Nginx --> Go Relay
   |                                                  |
   +-------------- WebRTC DataChannel ------------ Go Agent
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

## 中继选择

默认使用官方中继。自己部署了中继时，在「设置 → 本机 WebUI 与远程访问 → 远程访问」里打开「自部署中继」
（设置键 `general.remoteRelaySelfHosted`），再填写中继地址（`general.remoteRelayUrl`，仅允许不带凭据、
查询串和 fragment 的 HTTPS 地址）。开关关着一律走官方中继，设置里残留的自填地址不生效；开关打开但地址非法时
远程访问进入错误状态，不会偷偷回落到官方中继。改动保存即生效，Agent 自动重启。

## 桌面端入口

- 设置卡「本机 WebUI 与远程访问」分两块：上半「局域网访问」是原有的本机 WebUI 字段；下半「远程访问（手机 / 外网）」
  是启用开关、自部署中继、WSS 回退、状态、二维码、断开与停止，锚点 `#/settings#remote`。
- 手机图标「远程控制」在侧栏底部最左、设置「连接中心」卡标题右侧、连接中心弹窗标题栏各有一个；状态点表示
  关闭 / 等待扫码 / 在线 / 被控制 / 错误。点开的弹层可以一步「开启并生成二维码」、再生成、断开当前控制者、停止。
- 远程访问区块与手机图标只在持有 `native-device` 能力的窗口出现：手机和局域网浏览器里既不显示也不轮询。

## 配对与密钥协商

二维码内容是一个可直接打开的链接：

```text
https://ea.qdzwwqd.top/pair#<base64url(JSON)>
```

配对页 `pair.js` 从 `location.hash` 读出载荷、填进输入框并立刻把 fragment 从地址栏抹掉，教师点「安全连接」即可。
域名取载荷里的 `relay`：配对页会校验 `location.origin === payload.relay`，所以二维码必须指向 Agent 实际连接的那台中继。
载荷为 base64url(JSON)：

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
- 连接中心（`/im/*`）在远程面同样可用：dsh web 的登录会话由桌面主进程托管并随每个上游请求注入，
  重定向与 Cookie Path 按中继的 `/app/<deviceId>/` 前缀映射（`GatewayOptions.externalBasePath`），
  登录 Cookie 不下发到任何浏览器——手机端、局域网端都一样。
- 远程面的 CSP 是给应用自己的页面定的，代理给 `/im/*` 的响应改三处（否则面板在手机上是空壳）：
  去掉 `X-Frame-Options`、`frame-ancestors` 放开到 `'self'`（面板本来就是被应用页面嵌进 iframe 的文档）、
  `script-src` 补 `'unsafe-inline' 'unsafe-eval'`（dsh 页面带有自己的内联脚本、客户端启动用到 eval；
  这份内容在桌面与局域网 WebUI 里本来就不带 CSP 运行）。`connect-src`、`img-src` 等其余指令原样保留。
  查询串按字节透传：dsh 前端成批拉插件脚本的地址形如 `/plugins/??包a,包b&rev=…`，经 `searchParams` 重排会全部 404。
- **已知问题——中继限流挡住页面加载（待中继侧修复并重新部署）**：`server/internal/relay/http.go` 对除 `/health`、`/pair`、`/pair.js`
  以外的每个请求按来源地址限流，令牌桶初始 40 个、满一分钟才重置，已配对的 `/app/<deviceId>/…` 流量也计入。应用首屏一次加载就要
  46 个以上的请求（连接中心一次再加 20 多个子资源），第 41 个起全部 429，页面挂不出来；线上 Nginx 反代到只绑 loopback 的中继，
  所有手机与 Agent 在中继看来都是同一个地址，等于全站每分钟 40 个请求。应用侧无法规避。修法：带有效 `ea-remote-session` 的
  `/app/` 请求不受该限流（会话绑定 `deviceId + epoch`，本身就是授权），配对声明、隧道升级等未配对入口照旧限流。
  修好之前，`verify:webui:boot` 的「真实 Go 中继」一步报 `LIMITED`（不判失败，但会打印）；修好之后同一步自动变成完整断言。
- **同一处的第二个上限（一并修）**：中继对每台设备同时最多放行 8 个在途请求（`AcquireVisitor`），超出的回 429「device busy」，
  而连接中心的事件流、WebSocket 这类长连接会一直占着名额。本机浏览器对同一主机最多 6 个连接，碰不到它；线上经
  Cloudflare / Nginx 时并发更高，页面会零星加载失败（探针从主进程发 32 个并发：5 个成功、27 个 429）。
  修法：每设备上限提到 128、全站 1024（控制者唯一性另由 epoch 保证，这里只限资源）。
- HTML、API、上传下载禁止共享缓存；静态哈希资源是否缓存需显式配置。

## 安全与隐私

- 控制通道：P2P 使用 DTLS；WSS 回退使用上述应用层加密。
- 页面、文件和 `/im/*` 仍是 TLS 中继，服务端理论上可读取，UI 必须明示。
- Cookie：`HttpOnly; Secure; SameSite=Strict`，绑定 `deviceId + epoch`，默认 12 小时。
- 不记录 pairing code、token、私钥或业务内容；二维码使用 URL fragment，使用后清除。
- 所有 WS 限制帧大小、连接数、心跳与速率；旧 epoch 的帧一律拒绝。

## 部署

线上拓扑：VPS 上由 Nginx 提供 80/443 入口并反代到 `ea-remote serve`（只绑定 loopback），前面是 Cloudflare 代理；
不使用 cloudflared 隧道。详见 `docs/REMOTE_ACCESS_DEPLOYMENT.md`。
TURN 使用 Go 内嵌 Pion TURN，需要公网 UDP 3478 与中继端口；无法开放 UDP 时直接回退 WSS。
自托管服务器也可使用 Go ACME/TLS，不经过 Cloudflare。

## 验收

1. 两台桌面端同时接入，设备间路由隔离。
2. 第二控制者挤掉第一控制者，旧连接不能重连抢回。
3. P2P、TURN、WSS 三条路径可观测且自动回退。
4. Internal Host/native 通道不可达；二维码与令牌不进日志。
5. 官网、下载页、Releases API 与现有局域网 WebUI 无回归。
6. 连接中心：桌面带着上一个端口的旧登录 Cookie 也能打开（`verify:webui:boot` 的 stale-cookie 一步）；
   手机经中继打开 `/app/<deviceId>/im/`，面板可嵌入、脚本与接口全通、浏览器不落上游登录 Cookie（同一条探针的 remote-face 一步：真实浏览器 + 真实远程网关 + 按 Relay 口径洗头的中继替身 + 真实 dsh web）。
7. 接上**真实** Go 中继 + Agent 的同一条路径（同一条探针的 real-relay 一步，中继由 `server/` 源码临时构建）：扫码配对 → 落到
   `/app/<deviceId>/`、写入中继会话 Cookie → 应用经隧道挂出来 → 设置「连接中心」卡里的 iframe 指向 `/app/<deviceId>/im/` 且面板
   渲染出来，全程无 4xx/5xx、不落上游登录 Cookie。在「中继限流」已知问题修复并进入 `server/` 之前，这一步报 `LIMITED`。

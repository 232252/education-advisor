# 远程访问与 P2P 中继

## 目标与边界

- 一个 Go 中继同时服务多台桌面端；每台桌面端同一时刻只有一个控制者。
- 所有者在桌面端明确同意后才生成二维码。二维码短时、一次性、使用后自动轮换。另有一把可选的**访问钥匙**：
  扫一次的手机长期可连，电脑端随时可以作废（见「访问钥匙与恢复」）。
- 新控制者使用当前二维码时提升会话 `epoch`，旧会话、信令和 DataChannel 立即失效。
- 控制通道扫码后**立即经 WSS 中继可用**；WebRTC DataChannel（P2P / TURN）打通后无感切换，中途断开再退回中继。
- 中继可以开启账号登录：开启后只有登录过的电脑才能注册设备；手机端仍靠扫码（一次性二维码或访问钥匙），不需要账号。
- 页面、上传下载和 `/im/*` 首版走 HTTPS/WS 中继；核心 RPC 才走 P2P。
- 不暴露 Internal Host、owner token、`host`/`web-admin` principal 或 native 通道。

默认入口为 `https://ea.qdzwwqd.top/pair`、`https://ea.qdzwwqd.top/app/<deviceId>/`、恢复页 `https://ea.qdzwwqd.top/resume`
与实验申请页 `https://ea.qdzwwqd.top/apply`。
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

- `ea-remote serve`：多设备注册、配对、访问钥匙登记、控制者租约、信令、TURN、HTTP/WS 隧道、账号登录、实验申请码、恢复页。
- `ea-remote agent`：桌面侧 Agent，连接 Relay、协商 P2P、访问 loopback 网关；中继开启登录时带上账号 token，有访问钥匙时向中继登记。
- Electron：保管设备私钥、访问钥匙与中继账号（keystore 加密），启停 Agent，展示二维码、申请链接、钥匙与控制者状态。
- Browser：复用现有 WebUI，仅把 `/ws` 替换为 P2P/WS transport；连接被中继明确关闭时整页跳到中继的恢复页。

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

## 中继账号（必须登录才能用）

中继用 `-auth-user` + `-auth-password-file`（或环境变量 `EA_REMOTE_AUTH_USER` / `EA_REMOTE_AUTH_PASSWORD`）开启登录后，
只有电脑端需要登录，手机扫码不受影响：

- 主进程启动 Agent 前先 `GET /health`，响应里的 `"auth":"required"|"off"` 说明中继是否要求登录（探测不到时 Agent 照常启动，
  被拒会上报 401）。
- 需要登录时用保存的账号 `POST /auth/login` 换 token（JSON `{ "username", "password" }` → `{ "token", "expiresAt" }`，Unix 秒）。
  token 32 字节随机、中继只存散列、30 天有效，桌面端只留在内存、不落盘。
- 账号密码存在 keystore（`safeStorage` 加密），不进明文设置。登录入口在「设置 → 远程访问 → 中继账号」，只在中继明确要求登录时出现；
  「登录并保存」先向中继验证，密码错了不保存。退出登录、重置全部设置都会删掉它。
- Agent 注册设备（`/device`）必须带 `Authorization: Bearer <token>`，否则 401。运行中被拒时 Agent 上报 `auth` 事件，
  桌面端丢掉 token、自动重登一次并重启 Agent；再被拒就停在错误状态等教师处理，不会无限重启。
- 登录失败按账号退避：每累计 5 次失败锁 30 秒，逐次翻倍到 15 分钟。口令以 PBKDF2-HMAC-SHA256（60 万次）派生后留在内存，只用标准库。
- 界面拿到的不是错误文本而是问题码（`RemoteAccessStatus.authIssue`：`login-required` / `invalid-credentials` /
  `login-locked` / `relay-unreachable`），中英文提示各自本地化。

## 桌面端入口

- 设置卡「本机 WebUI 与远程访问」分两块：上半「局域网访问」是原有的本机 WebUI 字段；下半「远程访问（手机 / 外网）」
  是启用开关、自部署中继、中继账号（仅中继要求登录时）、经中继连接、状态、二维码、断开与停止，锚点 `#/settings#remote`。
- 手机图标「远程控制」在侧栏底部最左、设置「连接中心」卡标题右侧、连接中心弹窗标题栏各有一个；状态点表示
  关闭 / 等待扫码 / 在线 / 被控制 / 错误。点开的弹层可以一步「开启并生成二维码」、再生成、断开当前控制者、停止。
- 远程访问区块与手机图标只在持有 `native-device` 能力的窗口出现：手机和局域网浏览器里既不显示也不轮询。
- 两处都有一个「访问钥匙」区块：没有钥匙时是「生成访问钥匙」，点一下生成并直接出示二维码；已有钥匙时是「显示二维码 / 收起二维码」
  与「作废」。二维码按需经 `remote:key-show` 取，不出示时界面上没有它；钥匙二维码摆出来时一次性二维码让位（两张并排容易扫错）。
  「作废」要点两下（5 秒内第二下才生效）。钥匙二维码出示期间可以「复制链接」——链接里带着钥匙，只该发给自己。
  远程访问没在跑时也能先生成钥匙，提示「开启远程访问后可以显示二维码」；中继的 `/health` 没有 `accessKey` 能力位时提示「中继版本过旧」。
  控制者是凭钥匙连上时，状态旁标「凭访问钥匙连接」。

## 配对与密钥协商

二维码内容是一个可直接打开的链接：

```text
https://ea.qdzwwqd.top/pair#<base64url(JSON)>
```

配对页 `pair.js` 从 `location.hash` 读出载荷、填进输入框并立刻把 fragment 从地址栏抹掉。**扫码进入时页面直接自动配对**，
不需要再点任何按钮（原先要手动点一次「安全连接」）；按钮保留给手动粘贴配对码的情况，自动配对失败时会重新亮起。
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
或 `signal`（SDP/ICE JSON，以及下面握手用的 `handover`）。Relay 不解析内层业务内容。

## 访问钥匙与恢复（扫一次，长期可用）

一次性二维码只授权一次连接，连接一断（锁屏、切网、电脑或中继重启）就得回电脑前重扫。**访问钥匙**补的是这一段：
扫一次的手机以后凭中继发的「记住这台手机」凭据随时恢复，直到电脑端作废这把钥匙。取舍见 [ADR 0014](decisions/0014-remote-access-key-and-resume.md)。

### 钥匙

- 一把钥匙 = 256 位随机码 + 一对主机 P-256 密钥。材料只留在电脑端：主进程存 keystore（`ea-remote-access-key-v1`），
  Agent 经启动配置拿到、只留内存；日志里的钥匙码与主机私钥一律抹掉。
- 二维码与一次性二维码是同一个配对页，载荷多一个 `"kind": "key"`、没有 `exp`：

  ```json
  {
    "v": 1,
    "relay": "https://ea.qdzwwqd.top",
    "deviceId": "...",
    "pub": "base64url SPKI",
    "eph": "base64url SPKI",
    "sig": "base64url ECDSA-SHA256",
    "code": "256-bit random",
    "kind": "key"
  }
  ```

  签名只盖公开字段 `v, relay, deviceId, pub, eph, kind`（不盖码）：手机以后重新连接时手里没有码，
  凭固定下来的设备身份公钥验主机公钥。配对应答不回传码。
- Agent 每次注册后都向中继登记一遍钥匙（控制消息 `key.register`），中继重启后靠它恢复。中继只存码的散列、主机公钥与签名
  （`devices.json` 的 `accessKey`）。重复登记同一把钥匙只刷新签名（Agent 重启会重签，ECDSA 每次结果不同）；
  登记另一把不同的钥匙 = 换钥匙，旧钥匙与它记住的手机一并作废。登记时公钥必须就是这台设备登记的身份公钥。
- 凭钥匙建立的会话（`ClaimResponse.ViaKey`）控制通道密钥的派生材料是主机公钥而不是码；一次性二维码的路径不变：

  ```text
  salt = SHA256("ea-remote-v1\0" + deviceId + "\0" + epoch + "\0" + hostEphemeralPublicKey)
  ```

  两种会话各有一份两端共用的夹具 `tests/renderer/lib/fixtures/remote-key-kdf.json`（`protocol/kdf_vector_test.go` 与
  `remote-transport.test.ts` 各自核对，任何一端改了算法总有一边会红）。
- 「一键断开当前控制者」不动钥匙；「作废访问钥匙」才让钥匙、它记住的手机、凭它连着的控制者一起失效。
- 兼容：Agent 注册时申报 `access-key` 能力，`GET /health` 带 `"accessKey": true`。不申报的旧版桌面端一注册，
  中继就清掉这台设备的钥匙；新版桌面端连到旧中继时，界面把钥匙功能标成「中继版本过旧」。

### 记住的手机与恢复

- 凭钥匙配对成功时，中继给手机发 `ea-remote-remember`（256 位随机令牌；中继只存散列；每扫一次多一枚、每台设备最多 8 枚；
  180 天，恢复时续期；`HttpOnly; Secure; SameSite=Strict; Path=/app/<deviceId>/`）。页面脚本读不到它。
  手机端只固定一条公开信息：设备身份公钥（`localStorage` 的 `ea-remote-pins`，按设备号存）。
  设备号只认协议里的形状（`protocol.DeviceID`：32 字节散列的 base64url）：地址或二维码里不合法的设备号不会被当成对象属性名，
  读、写、清除固定公钥的三个函数对它一律不碰本地存储（存取走 `Map`，落盘才变成普通的 JSON 对象）；恢复页把它当作没有设备号，不发请求。
- `POST /app/<deviceId>/resume`（正文 `{ "eph": "<手机临时公钥>" }`，校验 Origin）凭 Cookie 重新建立会话：
  200 回新的会话 Cookie 与 `viaKey` 的 claim；401 没有有效的记住凭据（没用钥匙配对过，或钥匙已作废）；404 中继上没有这台设备；
  503 电脑离线；**409 另一台手机的控制通道还连着**。
- **恢复不抢座**：另一台手机连着时只回 409，不自动重连；控制通道已断、租约还在的旧会话直接接管。
- 恢复页 `https://<中继>/resume?deviceId=…&reason=…` 由中继提供（`resume.html|js`，零框架、同源 CSP）：

  | reason | 含义 | 恢复页的行为 |
  | --- | --- | --- |
  | `device-offline`、`ended`、没带原因 | 电脑离线、会话失效 | 自动重连；电脑离线时 2 秒起退避到 15 秒，显示「电脑不在线，正在等待…」 |
  | `owner` | 电脑端点了「一键断开」 | 显示原因与「重新连接」按钮，等人点 |
  | `replaced` | 被别的设备替换 | 同上 |
  | `key-revoked` | 钥匙已作废 | 清掉固定的设备公钥，提示回电脑端重新生成后扫码 |

  恢复成功后整页回到 `/app/<deviceId>/`。没有有效会话就去打开 `/app/<deviceId>/…` 的**页面导航**也回落到这一页
  （按 `Sec-Fetch-Dest: document` 判断；接口与 WebSocket 照旧 401），设备号从路径里取。带有效记住凭据的请求不受未配对入口的限流。

### 手机关闭原因

中继关闭手机的控制通道（`/app/<deviceId>/ws`）时用状态码说明原因，手机端 `classifyRemoteClose` 翻成 `RemoteCloseReason`：

| 码 | 原因 | 手机端（`web-bridge.ts`） |
| --- | --- | --- |
| 4001 | 被新的控制者替换 | 跳恢复页 `reason=replaced`，不自动重连 |
| 4002 | 电脑端断开 | 跳恢复页 `reason=owner`，不自动重连 |
| 4003 | 访问钥匙作废 | 跳恢复页 `reason=key-revoked` |
| 4004 | 电脑离线 | 跳恢复页 `reason=device-offline`，自动恢复 |
| 4005 | 会话已失效 | 跳恢复页 `reason=ended`，自动恢复 |
| 1006 / 1008 / 其它 | 断网、正常关闭、旧中继的笼统拒绝 | 照常退避重连 |

重连时握手没成功（浏览器只给 1006，看不到 HTTP 状态码）：手机带会话 Cookie 对应用页发一个 `HEAD`，分清是没网还是会话已失效——
401 交给恢复页，其余照常重连。中继关闭前另会发一条不加密的控制消息 `controller.revoked`（带 `reason`）兜底，旧中继也适用。

## 连接方式：中继优先与无感切换

允许经中继连接（`general.remoteAccessAllowRelay`，默认开）时，信令一建立就启用 WSS 中继，扫码后立即可用；
P2P 在后台继续尝试，DataChannel 打通后无感切换到它。关闭时不走中继，行为与以前一样：先 P2P / TURN，超时未通才报离线。

接收方要求序号严格递增，所以不能在两条通道之间直接倒换——两条流各自有序，合在一起却可能乱序，乱序的帧会被当成重放丢弃。
切换用一组分界帧握手：

```text
offer   控制端经 WSS 发出，是 WSS 上最后一条上行；之后的上行先暂存
ready   设备端经 WSS 回复，是 WSS 上最后一条下行；此后下行只走 DataChannel（ok=false 表示设备端没有可用的 DataChannel，留在中继）
go      控制端经 DataChannel 发出，是它上面的第一条；随后补发暂存帧，此后上行只走 DataChannel
```

握手 3 秒没完成、或设备端拒绝：留在中继，暂存帧依序补发，关掉 PeerConnection。已在 P2P 上运行时 DataChannel 断开：
控制端先经 WSS 发 `fallback` 再退回中继，上行继续、序号连续。中继优先但 P2P 迟迟打不通（30 秒）：只关掉 PeerConnection 释放资源，
中继上的连接不受影响。中继不可用的 P2P 优先路径走同一套握手，只是此刻还没有激活的通道，握手完成才对上层表现为「已连接」。

设置项文案随之从「允许 WSS 中继回退」改为「允许经 WSS 中继连接」。传输层留了一个内部常量 `REMOTE_P2P_UPGRADE`，
出问题时置为 `false` 即回到旧的「P2P 优先、超时回退」行为。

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
- 已配对的 `/app/<deviceId>/…` 请求**不再**按来源地址限流（中继限流修复）：限流本来对除 `/health`、`/pair`、`/pair.js`
  以外的每个请求生效，令牌桶 40 个、满一分钟才重置，已配对流量也计入。应用首屏一次就要 46 个以上的请求，第 41 个起全部 429；
  线上 Nginx 反代到只绑 loopback 的中继，所有手机在中继看来是同一个地址，等于全站每分钟 40 个请求。现在带有效 `ea-remote-session`
  的 `/app/` 请求免于此限流（会话绑定 `deviceId + epoch`，本身就是授权），配对声明、隧道升级、登录接口等未配对入口照旧限流。
- 每台设备的在途请求上限从 8 提到 128、全站 256 → 1024（同一处的第二个上限）。连接中心的事件流、WebSocket 这类长连接会一直占着名额，
  8 个时经 Cloudflare / Nginx 的并发会零星 429「device busy」；控制者唯一性另由 epoch 保证，这里只限资源。
  `verify:webui:boot` 的「真实 Go 中继」一步现在是完整断言：经中继的请求零 4xx/5xx、主进程 32 并发全部放行、静态资源逐字节一致。
- **缓存**（2026-12-06 起）：带内容哈希的静态资源（vite 产物 `/assets/<名字>-<至少 8 位哈希>.<扩展名>`，按去掉 `/app/<deviceId>/`
  前缀后的路径判断）返回 `Cache-Control: private, max-age=31536000, immutable`，**只进浏览器缓存**。应用文档、接口、上传下载、
  没带哈希的文件、连接中心 `/im/*`、单页应用路由的回退一律 `no-store`。响应里的 `Cache-Control` 恰好一份
  （以前中继外层写一份、代理又加一份，成了 `no-store, no-store`；两份并列时浏览器按更严的那份执行）。
  - 电脑端网关（`src/main/services/webui/static-assets.ts`）只在远程面（`surface: remote-web`）下这样做，局域网面与内部 Host 不变。
  - 中继是最后一道闸（`newAppProxy` 的 `ModifyResponse`）：路径是哈希资源、**并且**电脑端说的是「`private` + `immutable` +
    `max-age` 至少一天」才照原样放行；带 `public` / `no-store` / `no-cache`、没说、短命的，一律改成 `no-store`。所以旧桌面端配新中继、
    新桌面端配旧中继都还是 `no-store`，不会出现「只缓存了一半」。电脑端连不上时的 502 也带 `no-store`。
  - 为什么只要 `private`：路径里带设备号，应用文档与接口必须每次经中继鉴权，不能让 Cloudflare / Nginx 这类共享缓存存下来。
  - 效果（`verify:webui:boot` 真中继一步的度量）：首次打开 92 个请求、线上 577 KB；隔一会儿再打开，带哈希的资源 46 / 46 直接来自
    浏览器缓存、传输 0 字节，只剩应用文档要走网络。改前每次打开都是 92 个请求、1.72 MB。
- **压缩**：手机带来的 `Accept-Encoding` 原样经中继转给电脑端（以前一律改成 `identity`）。电脑端网关在远程面下对不小于 1 KiB 的
  文本类资源（js / mjs / css / json / html / svg / map / txt / webmanifest）按手机声明的编码选 brotli（第 6 档）或 gzip，带
  `Vary: Accept-Encoding`，结果按「文件 + 编码」留在内存里（条目上限 512，文件变了重压）。字体、图片、音视频不压；压了反而更大的
  原样发、不带 `Content-Encoding`。中继不解压也不重压，`Content-Encoding` / `Vary` / `Content-Length` 原样回给手机。
  手机到 Cloudflare 那一段 Cloudflare 本来就会压，这里省的是「电脑 → 中继」与隧道里的字节（一次首屏的哈希资源 1.69 MB → 0.57 MB），
  往返延迟不变。

## 实验申请一次性链接

实验室管理页的「分享申请页面」让中继签发一个一次性链接，申请人（外网，不配对、不登录）打开后勾选要做的实验并提交，
申请经中继转交到这台电脑，教师在实验室页审批。只有桌面端能签发（要经本机的远程访问 Agent）。

- 链接：`https://ea.qdzwwqd.top/apply#<base64url(JSON)>`，载荷 `{ "v": 1, "relay", "deviceId", "code", "exp" }`。
  申请码与配对码同规格：128 位随机、中继只存散列、绑定设备；**10 分钟过期、成功提交一次即作废**（打开页面、拉目录不消耗）。
- 中继新增 `GET /apply`、`/apply.js`、`/apply.css`（入口页，免登录、同源 CSP）、`POST /apply/catalog`、`POST /apply/submit`（校验 Origin 与请求体大小）。
- 中继校验申请码后，只把请求代理到设备的两个固定路径：`GET /lab-apply/catalog`（实验目录，只含 id / 名称 / 标签）与
  `POST /lab-apply/submit`。访客带来的请求头一概不带，凭据由 Agent 在隧道另一端注入；借申请码访问不了设备上的别的路径。
  设备回 2xx 才算消费申请码；设备离线（503）或拒绝（如实验室已关闭，409）时申请码保留，申请人可在有效期内重试。
- 设备侧由远程访问网关的 `GatewayOptions.labApply` 承接这两个路径，正文按不可信输入校验（类型、长度、控制字符），入库到
  `<数据目录>/lab/applications.json`（主进程持有、原子写，**不写台账 `lab.json`**）。详见 [ADR 0013](decisions/0013-lab-applications-and-relay-login.md)。
- 状态码给申请人的含义：410 链接已使用或过期、503 设备离线、409 正在提交或实验室已关闭、429 太频繁、400 内容不合规。

## 入口页在手机上的布局

`/pair`、`/resume`、`/apply` 三个页面由中继自己提供（`server/internal/relay/web/`，零框架），主要在手机上打开。三页共用一套规则：

- 页面铺满屏幕（`viewport-fit=cover`），刘海与 home 条由 `<main>` 四边的 `env(safe-area-inset-*)` 内边距让开；没有这两样的设备上就是普通内边距。
- 关掉了浏览器的下拉刷新（`html, body { overscroll-behavior-y: contain }`）：恢复页在自动重连，申请页填到一半，被下拉刷新打断就前功尽弃
  （申请码读过即从地址栏抹掉，刷新后回不来）。安卓 Chrome 认这条规则；iPhone 上的 Safari 能不能被它禁掉，还没在真机上确认。
- 输入控件统一用 16px 的正文字体（iOS 上字号小于 16px 的控件一聚焦，整页就被放大）；按钮与链接不小于 48px 高——恢复页的
  「去配对页重新扫码」是失联后唯一的出路，做成一整行；实验名称再长，标签也不折行。
- 配对页的内容包在 `<main>` 里，输入框不写死列数。2026-12-07 之前这两处都不对：手机上整页横向溢出约 120px，标题贴着屏幕左缘。

`verify:webui:boot` 的 real-relay 一步在配对之前先按 390 / 375 / 320 三种宽度量这三页：不横向溢出、正文离屏幕左右边缘至少 12px、
输入控件不小于 16px、按钮与链接不小于 48px 高、标签不折行、viewport 带 `viewport-fit=cover`、下拉刷新规则已生效、控制台没有报错。
这里量的是布局与计算样式；刘海机上的安全区、真实的下拉刷新、iOS 聚焦时不放大是浏览器行为，要在真机上确认。
这几页编在中继二进制里，**改动要重新部署中继才生效**。

## 心跳与重连

- 控制通道的三条 WebSocket（电脑端 ↔ Relay 的 `/device`、手机 ↔ Relay 的 `/app/<id>/ws`、Relay 对设备的探测）都用
  `wsjson.Heartbeat`：**心跳在独立 goroutine 里 ping，读循环只管读**。所用库 `coder/websocket` 的 `Ping` 自己不读连接，pong 要靠并发的
  `Reader` 读回来；和 `Read` 放进同一个循环会互相等待（2026-12-06 之前即如此：上线 25 秒后处理完手里那条消息就停住）。
- 每次 ping 带 2× 心跳间隔的超时；超时即 `CloseNow()`（`Close` 要先等对方回关闭帧，读循环占着读锁时白等 5 秒）。
  Cloudflare 会关闭空闲约 100 秒的 WebSocket，25 秒的心跳同时满足这一条。
- 电脑端掉线后按 1 秒起、翻倍到 30 秒退避重连；稳定跑过 30 秒的会话结束后退避归零。
- 手机在同一会话内重连时上行序号接着上次的地方数（标签页 `sessionStorage` 的 `ea-remote-uplink-seq`），对端仍按 epoch 严格递增地防重放。
- 电脑端 → 本机网关：32 KiB 以内的请求头与正文攒成一次写。分两次写时网关可能读完请求头就应答并关闭，晚到的正文留在内核接收缓冲里，
  Windows 关闭这种连接发的是 RST，已经发回的响应随之为弃（Relay 回 502 `device tunnel unavailable`）。
- Agent 的状态事件是整份快照：Go 的 `omitempty` 把零值字段整个省略，消费方按「字段不在 = 没有」理解（只在字段显式为 `null` 时才清空的话，
  重连成功后旧报错会一直挂在界面上）。

## 对话里的 AI 操作（`app_manage`）

教育参谋（`main`）可以在对话里操作远程访问，每一次都先弹教师确认，取消则什么都不做
（[ADR 0016](decisions/0016-ai-app-management-tools.md)）：

| 工具 | 做什么 | 等效的界面操作 |
|:-----|:-------|:---------------|
| `app_status` | 只读：开 / 关、连接方式、是否在配对、有没有访问钥匙 | 手机图标入口上的状态点 |
| `remote_start` / `remote_stop` | 开启 / 关闭远程访问 | 「远程控制」面板的主按钮、「停止」 |
| `remote_disconnect` | 断开当前控制者并作废本次配对 | 「一键断开当前控制者」 |
| `remote_pair` | 生成一次性配对，电脑端弹出面板出示二维码 | 「再生成」 |
| `remote_key_create` / `remote_key_revoke` | 生成 / 作废访问钥匙；生成时电脑端弹出面板并出示钥匙二维码 | 「访问钥匙」区块 |
| `app_set_setting` | 改远程访问开关、自部署中继开关、中继地址、允许经中继连接 | 「设置 → 远程访问」 |

- 配对码、访问钥匙、设备私钥、中继账号都不进对话：`remote_pair` / `remote_key_create` 只经 `remote:show-panel`
  （`native-device`，手机与局域网浏览器收不到）让电脑端弹出面板，返回给模型的只有一句「已在电脑端显示」。
- 中继账号的登录 / 登出没有对应的工具：密码不该出现在对话里。
- `remote:show-panel` 只有侧栏底部那一处入口响应；入口共三处（侧栏底部、设置卡标题、连接中心弹窗），都响应就会各弹一个面板。

## 安全与隐私

- 控制通道：P2P 使用 DTLS；WSS 回退使用上述应用层加密。中继优先时首屏走的就是这条加密 WSS。
- 页面、文件和 `/im/*` 仍是 TLS 中继，服务端理论上可读取，UI 必须明示。实验申请内容同样经中继转发，申请页上有明示。
- Cookie：会话 Cookie `ea-remote-session` 与记住凭据 `ea-remote-remember` 都是 `HttpOnly; Secure; SameSite=Strict`，
  路径限定在 `/app/<deviceId>/`；会话绑定 `deviceId + epoch`、默认 12 小时，记住凭据 180 天、随恢复续期。
- 不记录 pairing code、访问钥匙的码、申请码、账号口令、token、私钥或业务内容；二维码与申请链接使用 URL fragment，使用后清除。
  Agent 崩溃时进日志的 stderr 会抹掉 token、口令、设备私钥与访问钥匙。
  登录接口不跟随重定向（307/308 会把带口令的请求体重放到别的主机）。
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
7. 接上**真实** Go 中继 + Agent 的同一条路径（同一条探针的 real-relay 一步，中继由 `server/` 源码临时构建）：扫码**免点击**配对 → 落到
   `/app/<deviceId>/`、写入中继会话 Cookie → 应用经隧道挂出来 → 设置「连接中心」卡里的 iframe 指向 `/app/<deviceId>/im/` 且面板
   渲染出来，全程无 4xx/5xx、不落上游登录 Cookie、静态资源逐字节一致。
8. `npm run verify:remote-access`（真实浏览器 + 真实中继 / Agent / WebRTC）：扫码免点击；连接一建立就是中继可用，P2P 打通后无感切换、
   切换后 RPC 照常；没有 WebRTC 的环境留在中继；新扫码挤掉旧控制者。
9. 同一条探针的第二段：开了账号登录的中继上，未登录的设备被拒并上报；密码错 401、密码对才拿到 token 并注册成功。
10. 同一条探针的第三段：签发实验申请链接 → 申请页自动拉目录、填表提交，正文经中继与隧道到达设备的固定路径 → 同一链接第二次提交 410。
11. 同一条探针的第四段（访问钥匙）：凭钥匙扫码 → 中继发 HttpOnly 的记住凭据 → 手机连着时再发恢复请求 409（不抢座）→
    电脑端进程被杀，手机收到 `device-offline`，恢复页显示「电脑不在线」→ Agent 带同一把钥匙重启，恢复页自动回到应用，
    Agent 报告控制者凭钥匙连接 → 电脑端断开，手机收到 `owner`，恢复页停住不自动重连，点「重新连接」才回来 →
    作废钥匙，手机收到 `key-revoked`，恢复请求 401，直接打开应用页回落到恢复页并提示钥匙已作废。
12. 同一条探针 real-relay 一步的缓存与压缩度量（断言，不是只打印）：首次打开有带哈希的资源、都还没缓存、压缩后不到解码后的六成；
    同一会话再开一个窗口打开应用，带哈希的资源全部来自浏览器缓存、线上字节数不到首次的一半；应用文档、一个脚本、一个字体的
    `Cache-Control` 恰好一份（`no-store` / immutable / immutable），脚本带 `Content-Encoding: br`、字体不带。
13. 同一步在配对之前先量三个入口页在手机宽度下的布局（见上面「入口页在手机上的布局」）；把入口页换回修复前的版本，这一步变红。

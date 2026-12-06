# 远程访问部署

本文档面向自托管用户。`ea.qdzwwqd.top` 是 Go Relay 服务域名，`eea.qdzwwqd.top` 是官网，两者相互独立。远程路径为：

- `https://ea.qdzwwqd.top/pair`：扫码落地页（一次性二维码与访问钥匙共用）。
- `https://ea.qdzwwqd.top/app/<deviceId>/`：受控 WebUI。
- `https://ea.qdzwwqd.top/resume`：恢复页（凭访问钥匙配对过的手机断线后落在这里）。
- `https://ea.qdzwwqd.top/apply`：实验申请页（一次性链接，不需要配对）。
- `wss://ea.qdzwwqd.top/app/<deviceId>/ws`：信令与 WSS 回退。

官网首页、下载页和 `api.eea.qdzwwqd.top` 不受影响。

## 推荐拓扑

```text
Browser → Cloudflare → Nginx 443 → 127.0.0.1:8080 (ea-remote serve)
Browser ↔ Go Agent（WebRTC DataChannel）
Browser ↔ Go Agent（TURN；UDP 不通时留在 WSS）
```

Cloudflare 只承载 HTTPS/WSS。WebRTC DataChannel 与 TURN 不经过 Cloudflare，因此不要把
“Cloudflare 加速”理解为 P2P 数据面加速。VPS 的 Nginx 仅反代 Go Relay，不直接暴露桌面 loopback 网关。
扫码后连接先经 WSS 中继立即可用，DataChannel 打通后再无感切换，所以 Cloudflare 这一段是首屏的必经之路。

## 构建

```bash
cd server
go build -trimpath -ldflags='-s -w' -o ea-remote ./cmd/ea-remote
```

服务端与桌面 Agent 是同一个二进制的两个子命令：`ea-remote serve`、`ea-remote agent`。
桌面版由 Electron 安装包携带，用户不需要单独安装 Go。

## VPS 运行 Go Relay

推荐让 Go Relay 只监听 loopback，由 Nginx 提供公网入口：

```bash
ea-remote serve \
  -addr 127.0.0.1:8080 \
  -public-url https://ea.qdzwwqd.top \
  -data-dir /var/lib/ea-remote \
  -turn \
  -turn-listen 0.0.0.0:3478 \
  -turn-public-ip '<服务器公网 IP>' \
  -turn-port-min 49160 \
  -turn-port-max 49200
```

`-turn-public-ip` 必须是服务器真实公网 IP，不能填 Cloudflare 官网域名。`-turn-secret` 也可通过
`EA_REMOTE_TURN_SECRET` 环境变量提供，避免出现在进程命令行。TURN 需要放行 UDP 3478 和配置的
中继端口范围；无法开放 UDP 时去掉 `-turn`，P2P 失败会直接回退 WSS。

不使用 Cloudflare、直接由 Go 提供 HTTPS 时，追加：

```bash
  -tls-cert /etc/ea-remote/fullchain.pem \
  -tls-key /etc/ea-remote/privkey.pem
```

非 loopback 监听必须配置 TLS；明文 HTTP 只允许用于本机开发联调。

systemd 示例：

```ini
[Unit]
Description=Education Advisor Remote Relay
After=network-online.target
Wants=network-online.target

[Service]
User=ea-remote
Group=ea-remote
EnvironmentFile=-/etc/ea-remote/relay.env
ExecStart=/usr/local/bin/ea-remote serve -addr 127.0.0.1:8080 -public-url https://ea.qdzwwqd.top -data-dir /var/lib/ea-remote -turn -turn-listen 0.0.0.0:3478 -turn-public-ip ${EA_REMOTE_TURN_PUBLIC_IP} -turn-port-min 49160 -turn-port-max 49200
Restart=always
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/ea-remote

[Install]
WantedBy=multi-user.target
```

`/etc/ea-remote/relay.env` 中设置 `EA_REMOTE_TURN_SECRET=...` 与
`EA_REMOTE_TURN_PUBLIC_IP=<公网 IP>`，systemd 会把它们展开到启动参数/环境中。

## 开启账号登录（必须登录才能用）

中继默认不要求登录。加上账号与口令后，只有登录过的桌面端才能注册设备；手机端照旧靠一次性二维码，不需要账号：

```bash
ea-remote serve \
  -auth-user admin \
  -auth-password-file /etc/ea-remote/relay.password \
  ...
```

- 口令文件读第一行、首尾空白去掉；要求 8–1024 字节。也可以用环境变量 `EA_REMOTE_AUTH_USER` / `EA_REMOTE_AUTH_PASSWORD`
  （适合写进上面的 `relay.env`，避免口令出现在命令行）。账号与口令必须同时给：只给其一中继启动即报错，不会静默变成开放中继。
- 桌面端在「设置 → 远程访问 → 中继账号」里登录一次（口令经 keystore 加密保存）；登录接口 `POST /auth/login`，详见 `docs/REMOTE_ACCESS.md`。
- 登录 token 只存在中继内存里、30 天有效。中继重启后它随之失效：桌面端在运行中遇到 401 会自动重登一次，
  下次启动也会用保存的账号重新换 token，不需要教师重新输入口令。
- 登录失败按账号退避（5 次失败锁 30 秒起，逐次翻倍到 15 分钟）。忘记口令时改文件并重启中继即可。
- `GET /health` 会如实报告 `"auth":"required"`，可用它确认登录已生效。

**上线提醒（官方中继）**：一旦官方中继开启登录，≤ 3.3.7-beta.17 的旧版桌面端不带 token、注册不了设备，远程访问会停在那台电脑上；
需要升级到含账号登录的版本并在设置里登录后才能继续用。开启前先确认使用中的电脑都已升级，或分批通知。

## 访问钥匙与恢复页

访问钥匙让扫过一次的手机长期可连，电脑端可以随时作废；协议与取舍见 `docs/REMOTE_ACCESS.md` 与 ADR 0014。部署上要知道的：

- **先部署中继，再发桌面版。** 旧桌面 + 新中继行为不变；新桌面 + 旧中继时钥匙功能显示「中继版本过旧」，其余功能照常。
  `GET /health` 带 `"accessKey": true` 说明中继已支持。
- 不需要改 Nginx 或 Cloudflare：恢复页 `/resume` 与它的脚本（`/resume.js`、`/remote-entry.js`、`/entry.css`）由同一个二进制提供，
  都是普通 HTTPS 请求，响应带 `Cache-Control: no-store`。`/app/<deviceId>/resume` 是设备前缀下的一个 POST，由中继直接应答，不进隧道。
- `devices.json` 多了每个设备的 `accessKey`（码的散列、主机公钥、签名）与 `remembered`（记住的手机的令牌散列）两个字段，
  都不含明文密钥。**回滚到不含访问钥匙的旧版中继时这两个字段会在下一次写盘时丢失**：换回新版后，在线的桌面端会重新登记钥匙，
  但记住的手机名单回不来——手机要重新扫一次钥匙二维码（一次性二维码不受影响）。
- 中继重启会让在线的控制会话断几秒：凭钥匙配对过的手机自动恢复，用一次性二维码的手机要重新扫码。
- 降级桌面版要谨慎：不含访问钥匙的旧版桌面端一注册，中继就清掉这台设备的钥匙（不留一把没人管理的永久授权）。
  升级回新版后，电脑上原来那把钥匙还在、会自动重新登记，但手机要重新扫一次钥匙二维码。

## 静态资源缓存与压缩

带哈希的静态资源让手机浏览器长期缓存，文本类资源在电脑端压缩（细则见 `docs/REMOTE_ACCESS.md`「页面与文件中继」）。部署上要知道的：

- **先部署中继，再发桌面版。** 缓存头由中继把关：旧桌面 + 新中继、新桌面 + 旧中继都还是一律 `no-store`，不会出错，只是不提速；
  两边都更新后才生效。
- 不需要改 Nginx 或 Cloudflare。带哈希资源的响应是 `Cache-Control: private, max-age=31536000, immutable`：`private` 的响应
  Cloudflare 与 Nginx 的共享缓存都不会存（路径里带设备号，应用文档与接口必须每次经中继鉴权）。
- Nginx 这边不要给 `/app/` 加 `gzip`、`proxy_cache` 或 `add_header Cache-Control` 之类的指令：正文由电脑端按手机声明的编码压好、
  中继原样转出。Nginx 默认不给已带 `Content-Encoding` 的响应再压，显式配置过的要核对一遍。
- 中继重启、桌面版升级都不影响手机上已缓存的资源：内容变了文件名就变；应用文档照旧每次经中继取，不会拿到旧版本。
- 部署后核对：`curl -sI https://ea.qdzwwqd.top/pair` 的 `Cache-Control` 仍是 `no-store` 且只有一行。带哈希的资源要配对后才取得到，
  用手机浏览器的开发者工具看：一个脚本（地址形如 `/app/<deviceId>/assets/index-<哈希>.js`）的 `Cache-Control` 是上面那个值且只有一份、
  带 `Content-Encoding: br`、`cf-cache-status` 不是 `HIT`；再打开一次应用，这些请求的传输字节数是 0。

## Nginx 与 Cloudflare

为 `ea.qdzwwqd.top` 增加独立 Nginx 虚拟主机，80 端口反代到 `http://127.0.0.1:8080`；443 端口
使用覆盖 `*.qdzwwqd.top` 的证书并反代同一地址。配置 WebSocket Upgrade、流式响应和较长超时。
先执行 `nginx -t`，通过后仅 reload，不重启 Nginx。

Cloudflare 使用代理 A 记录将 `ea.qdzwwqd.top` 指向 VPS 公网 IP。当前区域 SSL 模式为 Full，
因此 Nginx 443 必须提供证书；不需要修改区域 SSL 设置。官网 `eea.qdzwwqd.top` 继续由
`rapid-sky-9499` Worker 的静态资源提供，与 Go Relay 分离。这条链路不需要 cloudflared 隧道：
`ea.qdzwwqd.top` 直接解析到 VPS，由 Nginx 反代 Go Relay。

Go Relay 没有根路径路由，`https://<中继域名>/` 返回 404 属正常，配对页在 `/pair`（桌面端二维码直接指向它）。
想让根路径也跳到配对页，在 Nginx 虚拟主机里加一条即可，不必改 Go 服务：

```nginx
location = / {
    return 302 /pair;
}
```

## 桌面端切换到自部署中继

1. 按上文在自己的服务器上运行 `ea-remote serve`，`-public-url` 填准备给教师扫码的 HTTPS 域名。
2. 桌面端打开「设置 → 本机 WebUI 与远程访问 → 远程访问（手机 / 外网）」，打开「自部署中继」。
3. 填写中继地址（例如 `https://relay.example.com`）后失焦保存，改动立即生效，Agent 自动重启。
4. 点侧栏底部的手机图标「远程控制」→「开启并生成二维码」，用手机相机扫码。

约束：

- 地址必须是 HTTPS，且不带凭据、查询串和 fragment；仅开发态可用环境变量 `EA_REMOTE_ALLOW_INSECURE_RELAY=1` 放行本机 HTTP。
- 「自部署中继」关着一律使用官方中继 `https://ea.qdzwwqd.top`，即使地址栏里留着自填地址也不生效。
- 开关打开但地址非法时，远程状态显示错误并停止，不会回落到官方中继。
- 自部署中继与桌面 Agent 的协议版本需一致（同一个 `ea-remote` 二进制构建）；协议字段见 `docs/REMOTE_ACCESS.md`。
- 中继要求登录时，在同一个设置区块的「中继账号」里登录后再开始远程访问。

## 安全说明

- 控制通道在 P2P 下由 DTLS 加密；WSS 中继使用浏览器与 Agent 之间的应用层加密。扫码后首屏走的就是这条加密 WSS。
- 页面、上传下载和 `/im/*` 仍经过 TLS 中继，服务端理论上可读取这些内容。实验申请内容同样经中继转发。
- 二维码 120 秒有效、单次使用，使用后桌面端生成新码；新码会挤掉当前控制者。二维码内容是
  `<中继>/pair#<base64url(JSON)>` 链接，手机相机可直接打开配对页，**不需要再点按钮**。
- 访问钥匙长期有效，直到电脑端作废：材料（码与主机私钥）只在电脑端的 keystore 里，中继只存码的散列。
  扫过钥匙的手机靠中继发的 HttpOnly Cookie 被记住（页面脚本读不到，每台设备最多 8 台手机，180 天、随恢复续期），
  断线后经 `/resume` 自动恢复；恢复不会挤掉正在连着的另一台手机（回 409，等人点「重试」）。
  钥匙二维码与「复制链接」里的链接都等于钥匙本身，只该给到自己手上；外泄后在电脑端「作废」即全部失效。
- 实验申请链接 10 分钟有效、成功提交一次即作废；申请码只在中继存散列，借它只能访问设备上的两个固定路径。
- 开启账号登录后，桌面端只保存经 keystore 加密的账号口令；登录 token 只留在桌面主进程内存与中继内存。
- 服务重启会使活动控制会话失效：用一次性二维码的手机需要重新扫码，用访问钥匙的手机自动恢复（登录 token 也会随之作废，桌面端会自动重登）。
- 不要在日志中输出 pairing code、访问钥匙的码与主机私钥、申请码、账号口令、设备私钥、桥接 token 或业务内容。

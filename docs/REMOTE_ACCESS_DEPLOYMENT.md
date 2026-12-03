# 远程访问部署

本文档面向自托管用户。`ea.qdzwwqd.top` 是 Go Relay 服务域名，`eea.qdzwwqd.top` 是官网，两者相互独立。远程路径为：

- `https://ea.qdzwwqd.top/pair`：扫码落地页。
- `https://ea.qdzwwqd.top/app/<deviceId>/`：受控 WebUI。
- `wss://ea.qdzwwqd.top/app/<deviceId>/ws`：信令与 WSS 回退。

官网首页、下载页和 `api.eea.qdzwwqd.top` 不受影响。

## 推荐拓扑

```text
Browser → Cloudflare → Nginx 443 → 127.0.0.1:8080 (ea-remote serve)
Browser ↔ Go Agent（WebRTC DataChannel）
Browser ↔ Go Agent（TURN；UDP 不通时回退 WSS）
```

Cloudflare 只承载 HTTPS/WSS。WebRTC DataChannel 与 TURN 不经过 Cloudflare，因此不要把
“Cloudflare 加速”理解为 P2P 数据面加速。VPS 的 Nginx 仅反代 Go Relay，不直接暴露桌面 loopback 网关。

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

## 安全说明

- 控制通道在 P2P 下由 DTLS 加密；WSS 回退使用浏览器与 Agent 之间的应用层加密。
- 页面、上传下载和 `/im/*` 仍经过 TLS 中继，服务端理论上可读取这些内容。
- 二维码 120 秒有效、单次使用，使用后桌面端生成新码；新码会挤掉当前控制者。二维码内容是
  `<中继>/pair#<base64url(JSON)>` 链接，手机相机可直接打开配对页。
- 服务重启会使活动控制会话失效，需要重新扫码。
- 不要在日志中输出 pairing code、设备私钥、桥接 token 或业务内容。

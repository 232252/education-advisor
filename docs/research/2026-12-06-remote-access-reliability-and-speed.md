# 调研报告：远程访问「一断就得重扫」与「Cloudflare 很慢」

> 日期：2026-12-06 ｜ 性质：**调研 + 分三批落地的计划（第 1 批已随本 PR 落地）**
> 背景：用户反馈三件事——① 远端一断就得重新扫码，想要一个「访问 key」长期可用、不要时换掉即失效；② 经 Cloudflare 很慢；③ 问 Cloudflare 能不能换端口一起提速、还有什么办法。
> 现状基线：`origin/main` = `6efb4826`（release 3.3.7-beta.18，含 PR #74）。线上中继的 `/health` 返回 `{"status":"ok","auth":"off"}`、`/pair.js` 已是扫码直连，即**线上中继已是 PR #74 之后的版本**。
> 实施计划见 [2026-12-06 计划](../plans/2026-12-06-remote-access-key-and-latency.md)；协议与部署见 [REMOTE_ACCESS](../REMOTE_ACCESS.md)、[REMOTE_ACCESS_DEPLOYMENT](../REMOTE_ACCESS_DEPLOYMENT.md)。

---

## 0. 速览结论

1. **「慢」「断开」「二维码点不动」主要来自我们自己的缺陷，不是网络**：心跳 `Ping` 与 `Read` 写在同一个循环里，而所用 WebSocket 库的 `Ping` 必须有并发的 `Reader` 才会返回。电脑端与中继两条连接都中招。
2. **「一断就得重扫」是授权模型使然**：一次性码、手机凭据只在标签页、中继会话只在内存；另外同一条会话里重连后帧序号从 1 重来，会被电脑端当重放丢掉。
3. **顺带查出并修掉一个线上会遇到的坑**：电脑端把请求头与正文分两次写给本机网关，Windows 下偶发「连接被重置」导致响应丢失，手机上表现为零星 502。
4. **Cloudflare 换端口没有用，绕过 Cloudflare 反而更差**（本机实测，见第二节）。约 250 毫秒的往返由地理距离决定，应用层能做的是**减少往返次数与传输量**（第 3 批）。
5. 分三批发：第 1 批心跳与重连修复（本 PR）→ 第 2 批访问钥匙 + 断线自动重连（已实现，见下第三节与第五节的手动清单）→ 第 3 批静态资源缓存 + 压缩（待做）。

---

## 一、现象与根因

### 1.1 心跳死锁 —— 「点了没反应」「连上后断开」「failed to ping」

**现象**（用户贴的界面）：状态是「在线，等待配对 / WSS 加密中继」，下面挂着一行 `failed to ping: use of closed network connection`；手机连上后操作没有回应，随后被断开。

**根因**：`server/internal/agent/agent.go` 的 `session()`（修复前第 224–249 行）与 `server/internal/relay/http.go` 的 `visitor()`（修复前第 250–281 行）都是同一个写法：

```go
for {
    select {
    case <-heartbeat.C:
        if err := conn.Ping(ctx); err != nil { return err }   // 阻塞在这里
    default:
    }
    typ, data, err := conn.Read(ctx)                          // 永远回不来
    …
}
```

而 `github.com/coder/websocket@v1.8.15` 的 `conn.go` 第 216–220 行写明：「Ping must be called concurrently with Reader as it does not read from the connection but instead waits for a Reader call to read the pong.」——pong 只在 `Read` 期间被读回来。于是：

- 上线超过一个心跳间隔（25 秒）后，**处理完手里那条消息**就停在 `Ping` 里，之后的消息一条也不读。所以二维码能生成（`pairing.created` 是心跳到期后处理掉的第一条），但随后的 `controller.claimed`、手机发来的 RPC 帧全部收不到。
- 停住之后这条连接不再有任何流量：电脑端不再回 pong，中继那边的心跳 goroutine 用的是 `context.Background()`，也永远等下去。最后由 Cloudflare 掐断空闲连接（约 100 秒），电脑端的 `Ping` 才以 `net.ErrClosed` 返回——这就是那行英文报错，然后重连、25 秒后再停，循环往复。
- 中继处理手机 `/ws` 的循环是同一写法：路由完心跳到期后的第一帧就停住，手机之后的帧不再读，P2P 协商拿不到后续候选也因此常常打不通。
- 现有测试都在 25 秒内跑完，所以一直没照出来。

中继 `deviceHeartbeat` 另有一处：`Ping` 没有超时，设备不再读时那条连接永远不被收尾。

**修法**（第 1 批）：

- `server/internal/wsjson/wsjson.go` 新增 `Heartbeat(ctx, conn, interval)`：在**独立 goroutine** 里按间隔 ping，每次 ping 带 `2×interval` 超时；超时就 `CloseNow()`（`Close` 要先等对方回关闭帧，读循环还占着读锁时要白等 5 秒）并返回包裹 `ErrNoPong` 的错误。
- Agent `session()`：读循环只管读，心跳交给 goroutine；心跳超时导致的断开报「对端不回应」而不是「连接已关闭」。
- 中继 `visitor()` 同样拆分，并删掉原本不起作用的 75 秒 deadline 计时器（它只在 `Read` 返回后才被检查）；`deviceHeartbeat` 改为调用同一个 `Heartbeat`。
- 回归测试用 40 毫秒心跳，先红后绿：`server/internal/agent/heartbeat_test.go`、`server/internal/relay/heartbeat_test.go`。

**同一处顺带修的两个问题**：

- `closeControlForTunnelRenewal` 原来直接关「当前」控制连接。旧会话的隧道协程可能在新会话注册之后才退出，那时关掉的是别人的连接，多出一轮重连。现在只关这条隧道所属会话的那一条。
- 重连退避只增不减（1 秒翻倍到 30 秒），掉线几次之后每次断开都要等满 30 秒，直到应用重启。现在稳定跑过 30 秒（`stableSession`）的会话结束后退避归零。

### 1.2 「一断就得重扫」—— 四个叠加原因

| # | 原因 | 位置 | 第 1 批 | 第 2 批 |
| --- | --- | --- | --- | --- |
| a | 电脑端与中继的控制连接一断，中继立刻作废手机会话（提升 epoch） | `store.go` `DetachControl`（第 390 行） | 心跳修好后这类断开基本消失 | 手机凭钥匙自动重新配对 |
| b | 手机的凭据（配对结果 + 临时私钥）只存在标签页级 `sessionStorage`，关掉就没了 | `web/pair.js` 第 92 行 | — | 钥匙存 `localStorage` |
| c | 中继的会话记录只在内存里，中继重启即失效 | `store.go` `deviceState` | — | 同 a |
| d | 同一条会话里 WebSocket 短暂断开后自动重连，手机端新建的通道 `sendSeq` 从 0 起，而电脑端要求严格递增 | `remote-transport.ts` `RemoteSecureChannel`、`protocol/secure.go` 第 128–130 行 | **已修**：序号按 (deviceId, epoch) 记在标签页里，重建通道时续号 | — |

授权模型本身（2026-12-02 确认）：128 位一次性码 120 秒、二维码用后轮换、没有「已授权设备」的持久记录。第 2 批在同一模型上加一把**长期有效的访问钥匙**，一次性二维码保留用于临时分享。

### 1.3 隧道偶发 502「device tunnel unavailable」

**发现经过**：第 1 批跑 `go test -race ./...` 时 `TestApplySubmitKeepsLinkWhenDeviceRejects` 偶发红。把改动全部暂存后在未改动的 beta.18 基线上跑 40 次，同样红 4 次——既有问题，与本次改动无关。

**根因**（`server/internal/tunnel/tunnel.go` `DialGateway`）：电脑端用 `out.Write(conn)` 把请求写给本机网关，HTTP 请求头与正文是**两次**写。网关一读到请求头就可能应答并关闭连接；晚一步才到的正文留在内核接收缓冲里。**Windows 关闭这种连接时发的是 RST 而不是 FIN**，已经发回来的响应随之为弃——电脑端从网关连接里读到 0 字节就报「连接被对方强制关闭」（诊断时抓到的原文：`response copied n=0 err=… wsarecv: An existing connection was forcibly closed by the remote host`），中继那头只能回 502。触发条件是带正文的小请求（提交、导入一类的 POST）加上时序，本机回环上约一成多。

**修法**：32 KiB 以内的请求把请求头与正文攒成**一次**写（`writeGatewayRequest`）；更大的请求（上传）的正文网关本来就要读完，照旧边读边写。测试 `server/internal/tunnel/gateway_request_test.go`（小请求一次写完、无正文一次写完、大请求正文完整送达）；原先 40 轮红 4 次的那组用例修后连跑 60 轮全绿。

### 1.4 界面上的原始英文报错与残留

- **残留**：Agent 的状态是整份快照，Go 的 `omitempty` 把零值字段整个省略（没有错误时**不带** `error` 字段）；而主进程 `remote-access-service.ts` 只在字段显式为 `null` 时才清空。于是重连成功后旧报错一直挂着——这就是「在线」与 `failed to ping` 同屏的原因。`pairing`、`pairingExpiresAt`、`controllerEpoch` 是同一个毛病（控制者断开后「一键断开当前控制者」按钮一直可点）。现有用例用的状态形状带着 `error: null`，与真实生产者对不上。
- **原始英文**：面板与设置卡直接显示 `status.error`。现在「在线但连不上中继」显示「与中继的连接中断，正在自动重连…」（`remote-status-text.ts` `remoteProblemText`），原始报错只进主进程日志。

---

## 二、Cloudflare 线路：事实与实测

### 2.1 官方事实

| 事实 | 出处 |
| --- | --- |
| 代理支持的 HTTPS 端口只有 443、2053、2083、2087、2096、8443（HTTP：80、8080、8880、2052、2082、2086、2095）；非 80/443 端口默认不缓存 | [Network ports](https://developers.cloudflare.com/fundamentals/reference/network-ports/) |
| 这些端口落在同一张 anycast 网络上：端口不决定进哪个机房，也不能「一起用」叠加带宽 | [What is Anycast?](https://www.cloudflare.com/zh-cn/learning/cdn/glossary/anycast-network) |
| WebSocket 所有套餐都支持；空闲会被关闭（社区实测约 100 秒），需要应用层心跳；**Argo 不兼容 WebSocket** | [WebSockets](https://developers.cloudflare.com/network/websockets/) |
| 免费 / Pro 套餐的大陆访问由境外机房服务；大陆机房要 Enterprise + ICP 备案 | [China Network FAQ](https://developers.cloudflare.com/china-network/faq)、[Infrastructure](https://developers.cloudflare.com/china-network/reference/infrastructure) |
| 浏览器缓存头（`private, max-age, immutable`）会透传给浏览器；`no-store` 不缓存 | [Cache-Control](https://developers.cloudflare.com/cache/concepts/cache-control/) |

### 2.2 本机实测（2026-12-06 14:30，青岛 · 中国移动宽带，`curl` 直测 `/health`）

| 路径 | 落地机房（`cf-ray`） | TCP 往返 | 丢包 | 小请求首字节 |
| --- | --- | --- | --- | --- |
| 经 Cloudflare，IPv4 | **SJC**（圣何塞） | 253–259 ms | 0%（ping 4/4） | 0.78–1.48 s |
| 经 Cloudflare，IPv6 | **SEA / LHR**（西雅图 / 伦敦） | 227–451 ms | — | 0.83–2.77 s |
| 直连 VPS `107.174.255.6`（绕过 Cloudflare） | — | 238 ms | **25%**（ping 丢 1/4）；4 次里 2 次 TCP 握手重传到 2.25 秒、1 次 TLS 阶段超时 | 1.85 s 起，常超时 |
| Cloudflare 备用端口 2053 / 2083 / 2087 / 2096 / 8443 | 同一边缘 | 与 443 相同（227–304 ms） | — | **全部挂到 20 秒超时**（源站 Nginx 未监听这些端口） |

其它观察：响应头带 `alt-svc: h3=":443"`，说明区域的 HTTP/3 已开启；源站证书是自签名（`O=qdzwwqd, CN=*.qdzwwqd.top`），直连模式浏览器不会接受。

### 2.3 结论

1. **换端口不能提速**：握手耗时与 443 完全一致，且现在根本打不通。
2. **绕过 Cloudflare 更差**：同样的往返距离，但直连丢包明显，Cloudflare 反而在吸收丢包。
3. 约 250 毫秒的往返是地理距离决定的。一个很小的新建 HTTPS 请求要 0.8–1.7 秒（DNS + TCP + TLS 各一到两个往返）。**应用层的抓手是减少往返次数与传输量**：
   - 已随本批落地：心跳修好后不再有无谓的断开与重连；
   - 第 3 批：带内容哈希的静态资源让手机缓存（重连时不再重拉整个界面）、中继链路启用压缩（现在所有响应强制 `no-store`、强制 `Accept-Encoding: identity`，等于每次都把界面原样经境外拉一遍）；
   - 可选（要另行拍板）：把中继放到线路更好的机房（香港到大陆约 30–60 ms）是唯一能根本降低延迟的办法，要花钱，且需先用测试 IP 验证去回程线路。

---

## 三、分批落地

| 批次 | 内容 | 状态 |
| --- | --- | --- |
| 第 1 批 | 心跳死锁、隧道重连误关、退避归零、网关 RST 丢响应、报错残留与中文提示、重连帧序号 | 本 PR |
| 第 2 批 | 访问钥匙（长期有效、可作废）+ 断线自动重连 + 被替换 / 被断开不抢回 | 已实现（叠在第 1 批上的第二个 PR）；计划见 [plans/2026-12-06](../plans/2026-12-06-remote-access-key-and-latency.md)，定稿见 [ADR 0014](../decisions/0014-remote-access-key-and-resume.md) |
| 第 3 批 | 哈希静态资源浏览器缓存 + 中继链路压缩 + 首屏字节量度量 | 待做 |

---

## 四、手动验证清单（第 1 批，部署后用正式版 + 手机）

每项记「通过 / 不通过 + 现象」。

1. 电脑端开启远程访问后放置 **2 分钟以上**，再点「生成二维码」：二维码立刻出现。
2. 手机扫码连接后**放置 3 分钟不操作**，再点界面里的任意操作：有回应（以前约 25 秒后就没反应）。
3. 手机锁屏 1 分钟后解锁、或 Wi-Fi 与流量互切：页面自动恢复，操作有回应，不需要重扫。
4. 电脑端状态行不再出现英文报错；断开网线几秒再插上，期间显示「与中继的连接中断，正在自动重连…」，恢复后提示消失。
5. 手机端经中继提交一次实验申请 / 导入（带正文的 POST），重复 20 次：没有 502。
6. 被控制时点「一键断开当前控制者」：按钮随即变灰，手机端显示被断开。

## 五、手动验证清单（第 2 批，中继与桌面版都更新后用正式版 + 手机）

每项记「通过 / 不通过 + 现象」。前提：中继已更新到含访问钥匙的版本（`GET /health` 带 `"accessKey": true`）。

1. 手机图标弹层 →「生成访问钥匙」：二维码随即出现；用手机相机扫，直接连上，不需要点任何按钮。
2. 手机关掉标签页（或锁屏 1 分钟）后，从书签 / 历史记录重新打开应用地址：直接回到应用，不需要扫码。
3. 电脑端完全退出应用，再打开并开启远程访问：期间手机上显示「电脑不在线（或没有开启远程访问），正在等待…」，
   电脑端上线后几秒内自动回到应用。
4. 中继服务重启（部署时会发生）：在线的手机断几秒后自动恢复。
5. 电脑端点「一键断开当前控制者」：手机显示「电脑端断开了这次连接。」与「重新连接」按钮，**不自动连**；点按钮后回来。
6. 另一台手机用一次性二维码连上：原来那台显示「另一台设备正在控制这台电脑。」，不自动抢回。
7. 电脑端「作废」（点两下，第二下才生效）：手机显示「访问钥匙已作废，请用电脑端重新生成后扫码。」，刷新也回不到应用；
   重新生成钥匙后手机需要重新扫码。
8. 弹层里「显示二维码」→「复制链接」，粘贴出的链接只该发给自己；在自己手机上打开同样能配对。
9. 中继还没更新时：「访问钥匙」处提示「中继版本过旧」，没有生成按钮；其余功能照常。

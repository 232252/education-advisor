// =============================================================
// WebUI 网关 — HTTP 或 HTTPS，按绑定范围监听
// 静态页 + 同源 WS RPC；每条请求都要 256-bit 令牌
// 局域网模式拒绝公网来源；TLS 最低 1.2
// =============================================================

import fs from 'node:fs'
import type { IncomingMessage } from 'node:http'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import { mimeForPath, resolveWithinRoot } from '../../bootstrap/app-protocol'
import { addWebUiFanoutListener } from '../../ipc/broadcast'
import {
  createWebInvokeEvent,
  dispatchSendHandler,
  hasInvokeHandler,
  invokeRegisteredHandler,
} from '../../ipc/handle'
import { log } from '../../utils/logger'
import {
  createAuthGuard,
  createPrefixCache,
  originAllowed,
  parseRequestUrl,
  remoteAllowed,
  securityHeaders,
  sessionCookie,
  tokensFromRequest,
  tokensMatch,
  type WebUiBind,
  type WebUiProtocol,
} from './security'
import type { TlsMaterial } from './tls'
import { createUploadPruner, createUploadSlots, receiveUpload } from './upload'

const requireWs = createRequire(import.meta.url)
const { WebSocketServer } = requireWs('ws') as {
  WebSocketServer: new (opts: {
    noServer: boolean
  }) => {
    handleUpgrade: (
      req: IncomingMessage,
      socket: import('node:stream').Duplex,
      head: Buffer,
      cb: (ws: WsClient) => void,
    ) => void
    emit: (ev: string, ...args: unknown[]) => boolean
    on: (ev: string, cb: (...args: unknown[]) => void) => void
    close: () => void
  }
}

type WsClient = {
  readyState: number
  send: (data: string) => void
  close: () => void
  /** 立刻销毁底层套接字,不等对方回关闭帧 */
  terminate: () => void
  on: (ev: string, cb: (...args: unknown[]) => void) => void
}

// batch248:静态文件的 Content-Type 与 app:// 协议共用一张表(mimeForPath)——
// 此前这里另抄了一份,少了 .ttf / .mp4 / .webp / .gif / .mjs:KaTeX 的字体与欢迎页的
// 介绍视频在网页版里被当成 application/octet-stream 且带 nosniff。

/** IPv6 允许段的重算间隔 */
const PREFIX_CACHE_TTL_MS = 10_000

export interface GatewayOptions {
  port: number
  token: string
  protocol: WebUiProtocol
  bind: WebUiBind
  ipv6: boolean
  tls?: TlsMaterial
  rendererRoot: string
  /** 浏览器上传落盘目录(聊天附件 / 花名册 / 试卷)。暂存性质:按修改时间清理,只留 7 天 */
  uploadsDir: string
  /** 清理暂存目录时不许删的文件(设置里引用的证书/私钥,网页版里选的落在暂存目录) */
  protectedUploads?: string[]
  devProxyUrl?: string
}

export interface GatewayHandle {
  port: number
  close: () => Promise<void>
}

interface RpcRequest {
  id?: string
  type?: string
  channel?: string
  args?: unknown[]
}

export { originAllowed, remoteAllowed } from './security'

function write(
  res: http.ServerResponse,
  status: number,
  body: string,
  type: string,
  extra?: Record<string, string>,
): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    ...securityHeaders(),
    ...extra,
  })
  res.end(body)
}

async function proxyDev(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  devProxyUrl: string,
): Promise<void> {
  // batch97: 畸形请求目标安全拒绝(正常相对路径解析结果与原实现一致)
  let target: URL
  try {
    target = new URL(req.url || '/', devProxyUrl)
  } catch {
    write(res, 400, 'bad request target', 'text/plain; charset=utf-8')
    return
  }
  await new Promise<void>((resolve) => {
    const p = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: req.method,
        headers: { ...req.headers, host: target.host },
      },
      (up) => {
        const headers = { ...up.headers, ...securityHeaders() }
        res.writeHead(up.statusCode || 502, headers)
        up.pipe(res)
        up.on('end', resolve)
      },
    )
    p.on('error', () => {
      write(
        res,
        502,
        '<!doctype html><meta charset="utf-8"><title>WebUI</title><p>开发服务器未启动，请先运行 npm run dev。</p>',
        'text/html; charset=utf-8',
      )
      resolve()
    })
    req.pipe(p)
  })
}

function serveStatic(res: http.ServerResponse, rendererRoot: string, urlPath: string): void {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0])
  } catch {
    write(res, 400, 'bad path', 'text/plain; charset=utf-8')
    return
  }
  if (decoded === '/' || decoded === '') decoded = '/index.html'
  const filePath = resolveWithinRoot(rendererRoot, decoded)
  if (!filePath) {
    write(res, 403, 'forbidden', 'text/plain; charset=utf-8')
    return
  }
  let resolved = filePath
  // batch87: existsSync 与 statSync 之间文件被删/独占(EBUSY/EACCES)时
  // statSync 同步抛错,onRequest 无 try 会成 uncaughtException 崩主进程
  // (batch62 只兜了读流 error)。stat 失败按「不可用」走 index 回退。
  let usable = false
  try {
    usable = fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()
  } catch {
    usable = false
  }
  if (!usable) {
    const fallback = resolveWithinRoot(rendererRoot, '/index.html')
    if (!fallback || !fs.existsSync(fallback)) {
      write(res, 404, 'not found', 'text/plain; charset=utf-8')
      return
    }
    resolved = fallback
  }
  const type = mimeForPath(resolved)
  res.writeHead(200, { 'Content-Type': type, ...securityHeaders() })
  // batch62: existsSync 与 open 之间文件可能被删/占用(EACCES/EBUSY) —
  // 读流 error 无监听会成 uncaughtException 崩主进程;响应头已发出,
  // 只能销毁连接(客户端见中断),不得让异常外溢。
  const stream = fs.createReadStream(resolved)
  stream.on('error', () => {
    res.destroy()
  })
  stream.pipe(res)
}

async function handleWsMessage(ws: WsClient, raw: string): Promise<void> {
  // 只在连接还开着时发;关了就丢(否则是对着已关闭的套接字说话)
  const reply = (payload: unknown) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(payload))
  }
  let msg: RpcRequest
  try {
    msg = JSON.parse(raw) as RpcRequest
  } catch {
    reply({ type: 'error', message: 'invalid json' })
    return
  }
  // batch248:合法 JSON 但不是对象(null / 数字 / 数组)——以前直接读 msg.channel 抛 TypeError,
  // 成了没人处理的拒绝(全局兜底记一条日志),客户端什么也收不到
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    reply({ type: 'error', message: 'invalid request' })
    return
  }
  const channel = typeof msg.channel === 'string' ? msg.channel : ''
  const args = Array.isArray(msg.args) ? msg.args : []
  const send = (ch: string, payload: unknown) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'event', channel: ch, data: payload }))
    }
  }
  const event = createWebInvokeEvent(send)

  if (msg.type === 'send') {
    dispatchSendHandler(channel, event, args)
    return
  }
  if (msg.type !== 'invoke' || !msg.id) {
    reply({ id: msg.id, type: 'error', message: 'invalid request' })
    return
  }
  if (!hasInvokeHandler(channel)) {
    reply({ id: msg.id, type: 'error', message: `Unknown IPC channel: ${channel}` })
    return
  }
  try {
    const data = await invokeRegisteredHandler(channel, event, args)
    reply({ id: msg.id, type: 'result', data })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    reply({ id: msg.id, type: 'error', message })
  }
}

function bindOnce(
  server: http.Server | https.Server,
  options: { port: number; host: string; ipv6Only?: boolean },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      const addr = server.address()
      resolve(typeof addr === 'object' && addr ? addr.port : options.port)
    }
    server.once('error', onError)
    server.listen(options, onListening)
  })
}

function closeServer(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close(() => resolve())
  })
}

/**
 * batch252:lan / all 模式按候选表逐个试绑。开了 IPv6(默认开)先试双栈 `::`——机器禁用了 IPv6
 * (学校统一管理的电脑常见)时 listen 报 EADDRNOTAVAIL / EAFNOSUPPORT,以前直接判「网关启动失败」,
 * 其实 0.0.0.0 能用。绑失败的服务器弃用(drop)、换一个新的接着试。
 * 端口被占(EADDRINUSE)与最后一个候选的失败原样抛出:编排层靠 EADDRINUSE 换端口重试。
 */
async function bindWithFallback(
  opts: GatewayOptions,
  onRequest: http.RequestListener,
  hosts: string[],
  attach: (server: http.Server | https.Server) => void,
  drop: () => void,
): Promise<{ port: number; host: string }> {
  let server = createAppServer(opts, onRequest)
  attach(server)
  for (const [i, host] of hosts.entries()) {
    const last = i === hosts.length - 1
    try {
      return { port: await bindOnce(server, { port: opts.port, host, ipv6Only: false }), host }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (last || code === 'EADDRINUSE') throw err
      log(
        'warn',
        'webui',
        `IPv6 bind on ${host} failed (${code ?? String(err)}), falling back to ${hosts[i + 1]}`,
      )
      drop()
      server = createAppServer(opts, onRequest)
      attach(server)
    }
  }
  throw new Error('bind: no host candidates')
}

function createAppServer(
  opts: GatewayOptions,
  onRequest: http.RequestListener,
): http.Server | https.Server {
  if (opts.protocol === 'https') {
    if (!opts.tls) throw new Error('HTTPS 需要证书')
    return https.createServer(
      {
        key: opts.tls.key,
        cert: opts.tls.cert,
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.3',
      },
      onRequest,
    )
  }
  return http.createServer(onRequest)
}

export function startWebUiGateway(opts: GatewayOptions): Promise<GatewayHandle> {
  const clients = new Set<WsClient>()
  const guard = createAuthGuard()
  // batch252:IPv6 允许段随网络变化刷新(最多每 10 秒重算一次)
  const currentPrefixes = createPrefixCache(PREFIX_CACHE_TTL_MS)
  // batch249:同时在收的上传有上限;暂存目录启动时清一次,之后收完文件顺手清
  const uploadSlots = createUploadSlots()
  const uploadPruner = createUploadPruner(opts.uploadsDir)
  const unsubFanout = addWebUiFanoutListener((channel, payload) => {
    const frame = JSON.stringify({ type: 'event', channel, data: payload })
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(frame)
    }
  })

  const clientIp = (req: IncomingMessage) => req.socket.remoteAddress || ''

  const admit = (req: IncomingMessage, res?: http.ServerResponse): boolean => {
    const ip = clientIp(req)
    if (!remoteAllowed(ip, opts.bind, currentPrefixes())) {
      if (res) write(res, 403, 'source denied', 'text/plain; charset=utf-8')
      return false
    }
    if (!originAllowed(req, opts.protocol) && req.headers.origin) {
      if (res) write(res, 403, 'origin denied', 'text/plain; charset=utf-8')
      return false
    }
    if (guard.blocked(ip)) {
      if (res) write(res, 429, 'too many attempts', 'text/plain; charset=utf-8')
      return false
    }
    // batch251:几份凭据里有一份对就放行——以前只比第一份,书签里过期的 ?k= 会盖过浏览器
    // 记住的有效 Cookie(401),还给这台设备记一次失败。只有全不对才算失败。
    if (!tokensFromRequest(req).some((presented) => tokensMatch(presented, opts.token))) {
      guard.fail(ip)
      if (res) {
        write(
          res,
          401,
          '<!doctype html><meta charset="utf-8"><title>WebUI</title><p>需要访问令牌。请从应用设置页复制带令牌的地址。</p>',
          'text/html; charset=utf-8',
        )
      }
      return false
    }
    guard.ok(ip)
    return true
  }

  const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    // batch97: 畸形请求目标先于鉴权安全解析 — 原 new URL 抛错无守卫,
    // 未鉴权请求即可 uncaughtException 且响应永挂连接泄漏。
    const url = parseRequestUrl(req)
    if (!url) {
      write(res, 400, 'bad request target', 'text/plain; charset=utf-8')
      return
    }
    if (!admit(req, res)) return
    const fromQuery = url.searchParams.get('k')
    if (fromQuery && tokensMatch(fromQuery, opts.token)) {
      res.setHeader('Set-Cookie', sessionCookie(opts.token, opts.protocol === 'https'))
    }
    if (url.pathname === '/ws') {
      write(res, 426, 'upgrade required', 'text/plain; charset=utf-8')
      return
    }
    if (url.pathname === '/upload') {
      if (req.method !== 'POST') {
        write(res, 405, 'method not allowed', 'text/plain; charset=utf-8')
        return
      }
      if (!uploadSlots.tryAcquire()) {
        // batch249:正在收的上传已到上限——不排队也不读正文,让客户端稍后再发。
        // 正文没读,连接必须随响应关掉。
        write(res, 503, 'too many concurrent uploads', 'text/plain; charset=utf-8', {
          'Retry-After': '2',
          Connection: 'close',
        })
        return
      }
      void (async () => {
        try {
          const result = await receiveUpload(req, opts.uploadsDir)
          if (result.ok) {
            // 收完顺手清一次旧文件(有间隔,不会每收一个就扫一遍目录)
            void uploadPruner.sweep(opts.protectedUploads ?? [])
            write(
              res,
              200,
              JSON.stringify({
                success: true,
                path: result.path,
                name: result.name,
                size: result.size,
              }),
              'application/json',
            )
            return
          }
          // 413 时正文没读完:连接随响应关掉,否则剩下的正文会被当成下一条请求
          write(
            res,
            result.status,
            result.error,
            'text/plain; charset=utf-8',
            result.status === 413 ? { Connection: 'close' } : undefined,
          )
        } catch (err) {
          write(
            res,
            500,
            err instanceof Error ? err.message : 'upload failed',
            'text/plain; charset=utf-8',
          )
        } finally {
          uploadSlots.release()
        }
      })()
      return
    }
    if (opts.devProxyUrl) {
      void proxyDev(req, res, opts.devProxyUrl)
      return
    }
    serveStatic(res, opts.rendererRoot, url.pathname)
  }

  const servers: Array<http.Server | https.Server> = []
  const wss = new WebSocketServer({ noServer: true })

  const onUpgrade = (req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    // batch97: 畸形升级目标安全断连(与 onRequest 同口径,零 uncaught)
    const url = parseRequestUrl(req)
    if (url?.pathname !== '/ws') {
      socket.destroy()
      return
    }
    if (!admit(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req)
    })
  }

  const attach = (server: http.Server | https.Server) => {
    server.on('upgrade', onUpgrade)
    servers.push(server)
  }
  /** 丢掉最后一个 attach 的服务器(绑失败、从未监听的那个) */
  const drop = () => {
    servers.pop()
  }

  wss.on('connection', (...args: unknown[]) => {
    const ws = args[0] as WsClient
    if (closing) {
      // 握手刚完成就赶上关停:直接断开,不入表
      try {
        ws.terminate()
      } catch {
        /* ignore */
      }
      return
    }
    clients.add(ws)
    // batch248:连接上没挂 error 监听——手机断网、协议出错时 ws 往连接上抛 error,
    // 没人接就成了未捕获异常(主进程的全局兜底会记一条,但没必要走到那一步)。
    // 这类错误之后连接自己会关,不用记日志。
    ws.on('error', () => {
      /* 连接自己会关 */
    })
    ws.on('message', (...msg: unknown[]) => {
      // batch248:关停已开始就不再处理——编排层此时已把 handle 置空、界面显示「未监听」
      if (closing) return
      void handleWsMessage(ws, String(msg[0]))
    })
    ws.on('close', () => {
      clients.delete(ws)
    })
  })

  /**
   * batch248:关停要立刻见效。以前对每个客户端只发关闭帧、等对方回——ws 库给这一步兜了 30 秒,
   * 期间 close() 的 Promise 不落定(编排层的 stop / 刷新令牌跟着卡住),旧网关也还在处理消息,
   * 而界面已经显示「未监听」。手机离开 Wi-Fi、标签页还开着时正是这样。现在:
   * 直接销毁 WS 套接字;HTTP 服务器 close() 之后把剩下的连接(keep-alive、握手中的)全切断。
   */
  let closing = false
  const close = () =>
    new Promise<void>((resClose) => {
      closing = true
      unsubFanout()
      for (const ws of clients) {
        try {
          ws.terminate()
        } catch {
          /* ignore */
        }
      }
      clients.clear()
      wss.close()
      const closed = servers.map((server) => {
        const done = closeServer(server)
        // 升级成 WS 的套接字不归 HTTP 服务器管,上面已经销毁;这里断的是普通连接
        server.closeAllConnections?.()
        return done
      })
      void Promise.all(closed).then(() => resClose())
    })

  return (async () => {
    try {
      // batch249:启动时清一次暂存目录(过期的旧文件、崩溃留下的半截文件);
      // 设置里引用的证书/私钥保留。清理失败静默,不影响监听。
      void uploadPruner.sweep(opts.protectedUploads ?? [], true)
      let port: number
      if (opts.bind === 'loopback') {
        const primary = createAppServer(opts, onRequest)
        attach(primary)
        port = await bindOnce(primary, { port: opts.port, host: '127.0.0.1' })
        log(
          'info',
          'webui',
          `${opts.protocol.toUpperCase()} gateway listening on 127.0.0.1:${port}`,
        )
        if (opts.ipv6) {
          const v6 = createAppServer(opts, onRequest)
          attach(v6)
          try {
            await bindOnce(v6, { port, host: '::1', ipv6Only: true })
            log('info', 'webui', `${opts.protocol.toUpperCase()} also on [::1]:${port}`)
          } catch (err) {
            log(
              'warn',
              'webui',
              `IPv6 loopback bind skipped: ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        }
      } else {
        const bound = await bindWithFallback(
          opts,
          onRequest,
          opts.ipv6 ? ['::', '0.0.0.0'] : ['0.0.0.0'],
          attach,
          drop,
        )
        port = bound.port
        log(
          'info',
          'webui',
          `${opts.protocol.toUpperCase()} gateway listening on ${bound.host}:${port} bind=${opts.bind}`,
        )
      }
      return { port, close }
    } catch (err) {
      await close()
      throw err
    }
  })()
}

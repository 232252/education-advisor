// =============================================================
// WebUI 网关 — HTTP 或 HTTPS，按绑定范围监听
// 静态页 + 同源 WS RPC；每条请求都要 256-bit 令牌
// 局域网模式拒绝公网来源；TLS 最低 1.2
// =============================================================

import { randomUUID } from 'node:crypto'
import fs, { createReadStream, promises as fsp } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import { decodeIpcArgs, encodeIpcArgs } from '@shared/ipc-args'
import {
  canAccessChannel,
  capabilitiesFor,
  isWebUiPrincipal,
  type WebUiPrincipal,
  type WebUiSurface,
} from '../../ipc/access-policy'
import { addWebUiFanoutListener } from '../../ipc/broadcast'
import {
  createWebInvokeEvent,
  dispatchSendHandler,
  hasInvokeHandler,
  invokeRegisteredHandler,
} from '../../ipc/handle'
import { log } from '../../utils/logger'
import { printService } from '../print-service'
import { contentDisposition, getDownloadService } from './downloads'
import { newFileId, registerUploadedFile } from './file-plane'
import { createDshImProxy } from './im-proxy'
import {
  clientIdCookie,
  clientIdFromRequest,
  createAuthGuard,
  createPrefixCache,
  isLoopbackAddress,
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
import {
  COMPRESS_MIN_BYTES,
  compressibleAssetType,
  IMMUTABLE_CACHE_CONTROL,
  isHashedAssetPath,
  pickContentEncoding,
  staticAssetCache,
} from './static-assets'
import { mimeForPath, resolveWithinRoot } from './static-files'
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

interface EventScope {
  sessionId?: string
  runId?: string
  taskId?: string
  agentId?: string
  clientId?: string
}

interface EventSubscription extends EventScope {
  channel: string
}

type GatewayConnection = WsClient & {
  principal: WebUiPrincipal
  surface: WebUiSurface
  /** 实际 TCP 对端是否为 loopback；由网关从 socket 推导并绑定到连接。 */
  loopback: boolean
  clientId: string
  stableClientId?: string
  subscriptions: Map<string, EventSubscription[]>
  lastSeen: number
}

// batch248:静态文件的 Content-Type 与 app:// 协议共用一张表(mimeForPath)——
// 此前这里另抄了一份,少了 .ttf / .mp4 / .webp / .gif / .mjs:KaTeX 的字体与欢迎页的
// 介绍视频在网页版里被当成 application/octet-stream 且带 nosniff。

/** IPv6 允许段的重算间隔 */
const PREFIX_CACHE_TTL_MS = 10_000

/** 与中继 maxApplySubmitBytes 一致:申请人提交的正文最多 16 KiB。 */
const LAB_APPLY_BODY_LIMIT = 16 * 1024

type GatewayWriter = (
  res: http.ServerResponse,
  status: number,
  body: string,
  type: string,
  extra?: Record<string, string>,
) => void

/** 读固定上限的请求正文;超过上限返回 null(调用方回 413 并关连接),此后到达的数据不再缓存。 */
function readLimitedBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (value: Buffer | null): void => {
      if (done) return
      done = true
      resolve(value)
    }
    req.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > limit) {
        // 不在这里掐连接:调用方还要回 413(带 Connection: close),
        // 响应发完后由 HTTP 服务器按 keep-alive 语义关连接,剩下的正文随之丢弃。
        finish(null)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish(Buffer.concat(chunks)))
    req.on('error', () => finish(null))
  })
}

/** 申请页的错误:带问题码与给申请人看的说明;实现方的意外错误不外泄细节。 */
function writeLabApplyError(res: http.ServerResponse, error: unknown, write: GatewayWriter): void {
  const known = error as { status?: unknown; code?: unknown; message?: unknown } | null
  const status =
    known && typeof known.status === 'number' && known.status >= 400 && known.status < 600
      ? known.status
      : 500
  const payload = {
    error: known && typeof known.code === 'string' ? known.code : 'internal',
    message:
      known && typeof known.message === 'string' && status !== 500
        ? known.message
        : '提交失败，请稍后重试。',
  }
  write(res, status, JSON.stringify(payload), 'application/json; charset=utf-8', {
    'Cache-Control': 'no-store',
  })
}

/**
 * 实验申请页的两个固定路径。能走到这里说明请求带着桥接 token(只有 Agent 的隧道持有),
 * 一次性申请码已在中继校验过;这里只认这两个路径,其余一律 404。
 */
async function serveLabApply(
  pathname: string,
  req: IncomingMessage,
  res: http.ServerResponse,
  routes: LabApplyRoutes,
  write: GatewayWriter,
): Promise<void> {
  const json = (status: number, body: unknown): void =>
    write(res, status, JSON.stringify(body), 'application/json; charset=utf-8', {
      'Cache-Control': 'no-store',
    })
  if (pathname === '/lab-apply/catalog') {
    if (req.method !== 'GET') {
      write(res, 405, 'method not allowed', 'text/plain; charset=utf-8')
      return
    }
    try {
      json(200, { experiments: await routes.catalog() })
    } catch (error) {
      writeLabApplyError(res, error, write)
    }
    return
  }
  if (pathname === '/lab-apply/submit') {
    if (req.method !== 'POST') {
      write(res, 405, 'method not allowed', 'text/plain; charset=utf-8')
      return
    }
    const body = await readLimitedBody(req, LAB_APPLY_BODY_LIMIT)
    if (!body) {
      // 正文没读完:连接随响应关掉,免得剩下的正文被当成下一条请求
      write(
        res,
        413,
        JSON.stringify({ error: 'too_large', message: '申请内容太长，请精简后重试。' }),
        'application/json; charset=utf-8',
        { Connection: 'close' },
      )
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(body.toString('utf8'))
    } catch {
      json(400, { error: 'invalid_application', message: '申请内容不是有效的 JSON。' })
      return
    }
    try {
      json(200, await routes.submit(parsed))
    } catch (error) {
      writeLabApplyError(res, error, write)
    }
    return
  }
  write(res, 404, 'not found', 'text/plain; charset=utf-8')
}

export interface GatewayOptions {
  port: number
  token: string
  /** 本地 Web 管理端凭据；映射 web-admin，不能访问 native-device。 */
  ownerToken?: string
  /** 内部 Host 与远程 WebUI 使用不同 Cookie 名称，避免同主机跨端口串用。 */
  tokenCookieName?: string
  clientCookieName?: string
  /** 内部 launch token 仅可用于 /bootstrap，且只消费一次。 */
  bootstrapOnlyToken?: boolean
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
  /**
   * 仅内部宿主装配的可信连接解析器。浏览器连接不能通过查询参数申请 admin；
   * 未提供时所有 WS 连接默认 teacher，显式 ?principal=readonly 可降为只读。
   */
  principalForRequest?: (req: IncomingMessage) => WebUiPrincipal | undefined
  /** 内部宿主可签发稳定客户端身份；远程浏览器只能使用 HttpOnly ea_cid。 */
  clientIdForRequest?: (req: IncomingMessage) => string | undefined
  /** 连接表面由服务端装配决定，renderer 不能自报。 */
  surface?: WebUiSurface
  surfaceForRequest?: (req: IncomingMessage, principal: WebUiPrincipal) => WebUiSurface
  /** 内部宿主额外允许的应用协议 origin;远程 WebUI 默认不允许 */
  allowedOrigins?: string[]
  /** 仅由装配层注入的额外响应头（例如远程面 CSP），不影响其他网关。 */
  extraSecurityHeaders?: Record<string, string>
  /**
   * 远程面经中继以 /app/<deviceId>/ 前缀对外暴露；dsh-im 代理据此映射重定向与 Cookie Path。
   * 内部宿主与局域网网关不传（同根部署）。
   */
  externalBasePath?: string
  /**
   * 实验申请页在设备侧的两个固定路径(GET /lab-apply/catalog、POST /lab-apply/submit)。
   * 只有远程访问网关装配:中继校验完一次性申请码后,把请求经设备隧道转到这里。
   * 路径固定、访客带来的头一概不带,凭据靠 Agent 注入的桥接 token。
   */
  labApply?: LabApplyRoutes
}

export interface LabApplyRoutes {
  /** 申请页能看到的实验目录(只有 id / 名称 / 标签) */
  catalog: () => Promise<unknown>
  /** 申请人提交的正文(不可信输入,由实现方校验);返回给申请页的 JSON */
  submit: (body: unknown) => Promise<unknown>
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
  /** 客户端声明的顶层 undefined 参数位置；JSON 本身无法表达 undefined。 */
  undefinedArgs?: unknown
  idempotencyKey?: string
  /** 浏览器标签页跨重连保留的稳定 ID；仅用于幂等去重，不参与事件授权。 */
  clientId?: string
  sessionId?: string
  runId?: string
  taskId?: string
  agentId?: string
}

const IDEMPOTENCY_TTL_MS = 5 * 60_000
const IDEMPOTENCY_MAX_ENTRIES = 1_000

type IdempotencyPayload = {
  id?: string
  type: 'result' | 'error'
  data?: unknown
  message?: string
  code?: string
  capability?: string
  recoverAction?: string
}
type IdempotencyEntry = {
  fingerprint: string
  expiresAt: number
  result: Promise<IdempotencyPayload>
}

/** 有界 TTL 缓存;关闭网关时整体 clear,不跨启动重放。 */
function createIdempotencyCache() {
  const entries = new Map<string, IdempotencyEntry>()
  const prune = () => {
    const now = Date.now()
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key)
    }
    while (entries.size >= IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }
  return {
    get(key: string): IdempotencyEntry | undefined {
      const entry = entries.get(key)
      if (entry && entry.expiresAt <= Date.now()) {
        entries.delete(key)
        return undefined
      }
      return entry
    },
    set(key: string, entry: IdempotencyEntry): void {
      prune()
      entries.set(key, entry)
    },
    clear: () => entries.clear(),
  }
}

export { originAllowed, remoteAllowed } from './security'

function writeHttpResponse(
  res: http.ServerResponse,
  status: number,
  body: string,
  type: string,
  extra?: Record<string, string>,
  extraSecurityHeaders?: Record<string, string>,
): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    ...securityHeaders(),
    ...extraSecurityHeaders,
    ...extra,
  })
  res.end(body)
}

async function proxyDev(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  devProxyUrl: string,
  extraSecurityHeaders?: Record<string, string>,
): Promise<void> {
  // batch97: 畸形请求目标安全拒绝(正常相对路径解析结果与原实现一致)
  let target: URL
  try {
    const base = new URL(devProxyUrl)
    target = new URL(req.url || '/', base)
    if (target.origin !== base.origin) throw new Error('cross-origin dev proxy target')
  } catch {
    writeHttpResponse(
      res,
      400,
      'bad request target',
      'text/plain; charset=utf-8',
      undefined,
      extraSecurityHeaders,
    )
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
        const headers = { ...up.headers, ...securityHeaders(), ...extraSecurityHeaders }
        res.writeHead(up.statusCode || 502, headers)
        up.pipe(res)
        up.on('end', resolve)
      },
    )
    p.on('error', () => {
      writeHttpResponse(
        res,
        502,
        '<!doctype html><meta charset="utf-8"><title>WebUI</title><p>开发服务器未启动，请先运行 npm run dev。</p>',
        'text/html; charset=utf-8',
        undefined,
        extraSecurityHeaders,
      )
      resolve()
    })
    req.pipe(p)
  })
}

// batch62: existsSync 与 open 之间文件可能被删/占用(EACCES/EBUSY) —
// 读流 error 无监听会成 uncaughtException 崩主进程;响应头已发出,
// 只能销毁连接(客户端见中断),不得让异常外溢。
function pipeStaticFile(filePath: string, res: http.ServerResponse): void {
  const stream = createReadStream(filePath)
  stream.on('error', () => {
    res.destroy()
  })
  stream.pipe(res)
}

function serveStatic(
  req: IncomingMessage,
  res: http.ServerResponse,
  rendererRoot: string,
  urlPath: string,
  extraSecurityHeaders?: Record<string, string>,
  remote = false,
): void {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0])
  } catch {
    writeHttpResponse(
      res,
      400,
      'bad path',
      'text/plain; charset=utf-8',
      undefined,
      extraSecurityHeaders,
    )
    return
  }
  if (decoded === '/' || decoded === '') decoded = '/index.html'
  const filePath = resolveWithinRoot(rendererRoot, decoded)
  if (!filePath) {
    writeHttpResponse(
      res,
      403,
      'forbidden',
      'text/plain; charset=utf-8',
      undefined,
      extraSecurityHeaders,
    )
    return
  }
  let resolved = filePath
  let fellBack = false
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
      writeHttpResponse(
        res,
        404,
        'not found',
        'text/plain; charset=utf-8',
        undefined,
        extraSecurityHeaders,
      )
      return
    }
    resolved = fallback
    fellBack = true
  }
  const type = mimeForPath(resolved)
  const base = { 'Content-Type': type, ...securityHeaders(), ...extraSecurityHeaders }
  if (!remote) {
    res.writeHead(200, base)
    pipeStaticFile(resolved, res)
    return
  }
  // 回落到应用文档的请求(单页应用的路由、不存在的文件)发的是 index.html,不能按哈希资源缓存。
  void serveRemoteStatic(req, res, resolved, base, !fellBack && isHashedAssetPath(decoded))
}

/**
 * batch279:远程面(手机经中继)的静态文件。带哈希的让浏览器长期缓存,文本类按手机声明的编码压缩
 * (见 static-assets.ts);其余面(局域网、内部 Host)走上面的老路。手机不要压缩、或文件压不小的时候,
 * 仍然边读边发。这里的任何失败都只销毁连接:响应头一旦发出就没法改口,异常也不能外溢。
 */
async function serveRemoteStatic(
  req: IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  base: Record<string, string>,
  cacheable: boolean,
): Promise<void> {
  try {
    const stat = await fsp.stat(filePath)
    if (!stat.isFile()) throw new Error('not a file')
    const cacheControl = cacheable ? IMMUTABLE_CACHE_CONTROL : (base['Cache-Control'] ?? 'no-store')
    // 能压缩的文件,应答取决于手机要什么编码:不管最后压没压,都带上 Vary。
    const compressible = compressibleAssetType(filePath) && stat.size >= COMPRESS_MIN_BYTES
    const encoding = compressible
      ? pickContentEncoding(
          typeof req.headers['accept-encoding'] === 'string'
            ? req.headers['accept-encoding']
            : undefined,
        )
      : ''
    const vary = compressible ? { Vary: 'Accept-Encoding' } : {}
    if (!encoding) {
      res.writeHead(200, { ...base, 'Cache-Control': cacheControl, ...vary })
      pipeStaticFile(filePath, res)
      return
    }
    const compressed = await staticAssetCache.body(filePath, encoding, stat)
    res.writeHead(200, {
      ...base,
      'Cache-Control': cacheControl,
      ...vary,
      ...(compressed.encoded ? { 'Content-Encoding': encoding } : {}),
      'Content-Length': compressed.body.length,
    })
    res.end(req.method === 'HEAD' ? undefined : compressed.body)
  } catch {
    res.destroy()
  }
}

const INTERACTION_CHANNELS = new Set(['teacher-confirm:request', 'agent-question:request'])
const RESPONSE_CHANNELS = new Set(['teacher-confirm:respond', 'agent-question:respond'])

function interactionRequestId(channel: string, payload: unknown): string | undefined {
  if (!INTERACTION_CHANNELS.has(channel) || !payload || typeof payload !== 'object')
    return undefined
  const row = payload as { id?: unknown; requestId?: unknown }
  const id = channel === 'teacher-confirm:request' ? row.id : row.requestId
  return typeof id === 'string' && id ? id : undefined
}

function interactionResponseId(channel: string, args: unknown[]): string | undefined {
  if (!RESPONSE_CHANNELS.has(channel)) return undefined
  const first = args[0]
  if (typeof first === 'string') return first
  if (first && typeof first === 'object') {
    const id = (first as { requestId?: unknown }).requestId
    if (typeof id === 'string') return id
  }
  return undefined
}

function eventScope(payload: unknown): EventScope {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {}
  const row = payload as Record<string, unknown>
  const scope: EventScope = {}
  for (const key of ['sessionId', 'runId', 'taskId', 'agentId', 'clientId'] as const) {
    const value = row[key]
    if (typeof value === 'string' && value) scope[key] = value
  }
  return scope
}

/** 事件点名的连接身份(负载顶层的 clientId): 有就是发给这条连接的定向事件 */
function eventNamedClient(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const value = (payload as { clientId?: unknown }).clientId
  return typeof value === 'string' && value ? value : undefined
}

function subscriptionFromMessage(msg: RpcRequest): EventSubscription | null {
  if (!msg.channel) return null
  const subscription: EventSubscription = { channel: msg.channel }
  for (const key of ['sessionId', 'runId', 'taskId', 'agentId'] as const) {
    const value = msg[key]
    if (typeof value === 'string' && value) subscription[key] = value
  }
  return subscription
}

function scopesFromArgs(channel: string, args: unknown[]): EventScope {
  const scope: EventScope = {}
  if (channel === 'agent:run-manual') {
    if (typeof args[0] === 'string') scope.agentId = args[0]
    if (typeof args[3] === 'string') scope.sessionId = args[3]
  }
  if (channel.startsWith('grading:') && typeof args[0] === 'string') scope.taskId = args[0]
  for (const arg of args) {
    if (!arg || typeof arg !== 'object' || Array.isArray(arg)) continue
    const row = arg as Record<string, unknown>
    for (const key of ['sessionId', 'runId', 'taskId', 'agentId'] as const) {
      const value = row[key]
      if (typeof value === 'string' && value) scope[key] = value
    }
  }
  return scope
}

function subscriptionMatches(subscription: EventSubscription, scope: EventScope): boolean {
  for (const key of ['sessionId', 'runId', 'taskId', 'agentId', 'clientId'] as const) {
    const expected = scope[key]
    if (expected && subscription[key] !== expected) return false
  }
  return true
}

/**
 * 点名连接上的订阅范围只是筛选条件: 订阅写了的范围键要与事件一致, 没写的不限
 * (不带范围的订阅什么范围的事件都收)。与 subscriptionMatches 不同 —— 那个是给归属不明的
 * 范围事件用的: 只有逐个键都对得上的订阅才收。
 */
function subscriptionCovers(subscription: EventSubscription, scope: EventScope): boolean {
  for (const key of ['sessionId', 'runId', 'taskId', 'agentId'] as const) {
    const wanted = subscription[key]
    if (wanted && wanted !== scope[key]) return false
  }
  return true
}

async function handleWsMessage(
  ws: GatewayConnection,
  raw: string,
  responseOwners: Map<string, string>,
  scopeOwners: Map<string, { clientId: string; at: number }>,
  uploadsDir: string,
  inFlight: Set<GatewayConnection>,
  idempotency: ReturnType<typeof createIdempotencyCache>,
): Promise<void> {
  // 只在连接还开着时发;关了就丢(否则是对着已关闭的套接字说话)
  const reply = (payload: unknown) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(payload))
  }
  ws.lastSeen = Date.now()
  let msg: RpcRequest
  try {
    msg = JSON.parse(raw) as RpcRequest
  } catch {
    reply({
      type: 'error',
      message: 'invalid json',
      code: 'INVALID_JSON',
      capability: 'transport',
      recoverAction: 'retry',
    })
    return
  }
  // batch248:合法 JSON 但不是对象(null / 数字 / 数组)——以前直接读 msg.channel 抛 TypeError,
  // 成了没人处理的拒绝(全局兜底记一条日志),客户端什么也收不到
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    reply({
      type: 'error',
      message: 'invalid request',
      code: 'INVALID_REQUEST',
      capability: 'transport',
      recoverAction: 'retry',
    })
    return
  }
  if (msg.type === 'ping') {
    reply({ type: 'pong', at: Date.now() })
    return
  }
  if (msg.type === 'pong') return
  if (msg.type === 'subscribe') {
    const subscription = subscriptionFromMessage(msg)
    if (!subscription) {
      reply({
        id: msg.id,
        type: 'error',
        message: 'invalid subscription',
        code: 'INVALID_SUBSCRIPTION',
        capability: 'subscription',
        recoverAction: 'retry',
      })
      return
    }
    const decision = canAccessChannel(ws.principal, subscription.channel, ws.surface)
    if (!decision.allowed) {
      reply({
        id: msg.id,
        type: 'error',
        message: decision.reason,
        code: decision.code,
        capability: decision.capability,
        recoverAction: decision.recoverAction,
      })
      return
    }
    const list = ws.subscriptions.get(subscription.channel) ?? []
    if (!list.some((item) => JSON.stringify(item) === JSON.stringify(subscription)))
      list.push(subscription)
    ws.subscriptions.set(subscription.channel, list)
    reply({ id: msg.id, type: 'subscribed', channel: subscription.channel })
    return
  }
  if (msg.type === 'unsubscribe') {
    if (msg.channel) ws.subscriptions.delete(msg.channel)
    reply({ id: msg.id, type: 'unsubscribed', channel: msg.channel })
    return
  }
  const channel = typeof msg.channel === 'string' ? msg.channel : ''
  let args: unknown[]
  try {
    args = decodeIpcArgs(Array.isArray(msg.args) ? msg.args : [], msg.undefinedArgs)
  } catch {
    reply({
      id: msg.id,
      type: 'error',
      message: 'invalid request',
      code: 'INVALID_REQUEST',
      capability: 'transport',
      recoverAction: 'retry',
    })
    return
  }
  const requesterId = ws.stableClientId ?? ws.clientId
  const callScope = scopesFromArgs(channel, args)
  const send = (ch: string, payload: unknown) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'event', channel: ch, data: payload }))
    }
  }
  const event = createWebInvokeEvent(send, {
    principal: ws.principal,
    surface: ws.surface,
    clientId: requesterId,
    uploadsDir,
    // 服务端从已通过来源校验的实际连接推导，不读取 WS 帧/请求参数。
    loopback: ws.loopback,
    ...callScope,
  })
  const deny = (reason: string, extra?: Record<string, unknown>) =>
    reply({
      id: msg.id,
      type: 'error',
      message: reason,
      code: extra?.code ?? 'RPC_DENIED',
      capability: extra?.capability ?? channel,
      recoverAction: extra?.recoverAction ?? 'contact-admin',
      ...extra,
    })
  const responseId = interactionResponseId(channel, args)

  if (msg.type === 'send' || msg.type === 'invoke') {
    const decision = canAccessChannel(ws.principal, channel, ws.surface)
    if (!decision.allowed) {
      deny(decision.reason, {
        code: decision.code,
        capability: decision.capability,
        recoverAction: decision.recoverAction,
      })
      return
    }
    // 确认/提问只能由收到该请求的连接作答；未知归属的远程请求也拒绝。
    if (responseId && ws.principal !== 'admin' && ws.principal !== 'host') {
      if (!responseOwners.get(responseId)) {
        deny(`No interaction owner for request: ${responseId}`)
        return
      }
    }
  }

  if (msg.type === 'invoke') {
    for (const [key, value] of Object.entries(callScope)) {
      scopeOwners.set(`${key}\u0000${value}`, { clientId: requesterId, at: Date.now() })
    }
  }

  if (msg.type === 'send') {
    if (responseId) {
      const owner = responseOwners.get(responseId)
      if (owner !== ws.clientId) {
        deny(`Interaction ${responseId} belongs to another client`)
        return
      }
      dispatchSendHandler(channel, event, args)
      responseOwners.delete(responseId)
      return
    }
    dispatchSendHandler(channel, event, args)
    return
  }
  if (msg.type !== 'invoke' || !msg.id) {
    reply({
      id: msg.id,
      type: 'error',
      message: 'invalid request',
      code: 'INVALID_REQUEST',
      capability: channel,
      recoverAction: 'retry',
    })
    return
  }
  if (!hasInvokeHandler(channel)) {
    reply({
      id: msg.id,
      type: 'error',
      message: `Unknown RPC channel: ${channel}`,
      code: 'UNKNOWN_RPC_CHANNEL',
      capability: channel,
      recoverAction: 'upgrade-client',
    })
    return
  }
  if (responseId) {
    const owner = responseOwners.get(responseId)
    if (
      owner !== ws.clientId &&
      !((ws.principal === 'admin' || ws.principal === 'host') && !owner)
    ) {
      deny(`Interaction ${responseId} belongs to another client`)
      return
    }
  }
  const requestedIdempotencyKey = typeof msg.idempotencyKey === 'string' ? msg.idempotencyKey : ''
  if (requestedIdempotencyKey.length > 128) {
    deny('invalid idempotency key')
    return
  }
  // 隐私读写不得重放：锁定后同 key 仍可能取得此前缓存的真名列表或重复写入。
  const idempotencyKey = channel.startsWith('privacy:') ? '' : requestedIdempotencyKey
  inFlight.add(ws)
  const cacheKey = idempotencyKey
    ? `${ws.principal}\u0000${requesterId}\u0000${idempotencyKey}`
    : ''
  const encodedArgs = encodeIpcArgs(args)
  const fingerprint = JSON.stringify([channel, encodedArgs.args, encodedArgs.undefinedArgs ?? []])
  const cached = cacheKey ? idempotency.get(cacheKey) : undefined
  if (cached && cached.fingerprint !== fingerprint) {
    inFlight.delete(ws)
    deny(`Idempotency key conflict: ${idempotencyKey}`)
    return
  }
  try {
    let payload: IdempotencyPayload
    if (cached) {
      payload = await cached.result
    } else {
      const result = (async (): Promise<IdempotencyPayload> => {
        try {
          const data = await invokeRegisteredHandler(channel, event, args)
          return { id: msg.id, type: 'result', data }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            id: msg.id,
            type: 'error',
            message,
            code: 'RPC_HANDLER_FAILED',
            capability: channel,
            recoverAction: 'retry-or-contact-admin',
          }
        }
      })()
      if (cacheKey) {
        idempotency.set(cacheKey, {
          fingerprint,
          expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
          result,
        })
      }
      payload = await result
    }
    if (responseId) responseOwners.delete(responseId)
    reply({ ...payload, id: msg.id })
  } finally {
    inFlight.delete(ws)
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
  const write = (
    res: http.ServerResponse,
    status: number,
    body: string,
    type: string,
    extra?: Record<string, string>,
  ): void => writeHttpResponse(res, status, body, type, extra, opts.extraSecurityHeaders)
  const tokenCookieName = opts.tokenCookieName ?? 'ea_k'
  const clientCookieName = opts.clientCookieName ?? 'ea_cid'
  let bootstrapTokenConsumed = false
  const clients = new Set<GatewayConnection>()
  let connectionGeneration = 0
  const inFlight = new Set<GatewayConnection>()
  const responseOwners = new Map<string, string>()
  const scopeOwners = new Map<string, { clientId: string; at: number }>()
  const idempotency = createIdempotencyCache()
  const guard = createAuthGuard()
  const imProxy = createDshImProxy({
    getHost: async () => (await import('../../ipc/dsh-im-handlers')).getDshImHost(),
    allowedOrigins: opts.allowedOrigins,
    extraSecurityHeaders: opts.extraSecurityHeaders,
    externalBasePath: opts.externalBasePath,
  })
  // batch252:IPv6 允许段随网络变化刷新(最多每 10 秒重算一次)
  const currentPrefixes = createPrefixCache(PREFIX_CACHE_TTL_MS)
  // batch249:同时在收的上传有上限;暂存目录启动时清一次,之后收完文件顺手清
  const uploadSlots = createUploadSlots()
  const uploadPruner = createUploadPruner(opts.uploadsDir)
  const unsubFanout = addWebUiFanoutListener((channel, payload) => {
    const requestId = interactionRequestId(channel, payload)
    let owner: string | undefined
    let dropInteraction = false
    if (requestId) {
      owner = responseOwners.get(requestId)
      if (!owner) {
        // 现有 sender 只有 requestId，没有来源连接。优先使用仍在执行的业务调用；
        // 无法唯一识别发起者时不广播交互请求，避免把确认/提问发给其他客户端。
        const explicitTarget =
          payload && typeof payload === 'object'
            ? (payload as { clientId?: unknown }).clientId
            : undefined
        const targetClient =
          typeof explicitTarget === 'string'
            ? [...clients].find(
                (c) => c.clientId === explicitTarget || c.stableClientId === explicitTarget,
              )
            : undefined
        if (targetClient) {
          owner = targetClient.clientId
        } else if (typeof explicitTarget === 'string') {
          dropInteraction = true
        } else {
          const candidates = inFlight.size
            ? [...inFlight]
            : [...clients].filter((c) => c.principal !== 'admin')
          const eligible = candidates.length ? candidates : [...clients]
          if (eligible.length === 1 && canAccessChannel(eligible[0].principal, channel).allowed) {
            owner = eligible[0].clientId
          }
        }
        if (owner) responseOwners.set(requestId, owner)
        else dropInteraction = true // 归属不明确：丢弃，绝不跨客户端广播
      }
    }
    if (dropInteraction) return
    const scope = eventScope(payload)
    // 点名的范围事件: 事件自带 clientId(对话状态事件; 别的范围事件由 sendToRenderer 按发出时的宿主调用
    // 上下文补上)。下面按范围键判归属, 而 runId 从不登记 —— 不认点名的话, 发起运行的连接收不到自己的
    // 对话状态(#69 起, beta.24–29: 对话页停在「…」)。
    // 点名的连接已经断开: 不转发给别的连接。
    const named = eventNamedClient(payload)
    const target =
      typeof named === 'string'
        ? [...clients].find((c) => c.clientId === named || c.stableClientId === named)
        : undefined
    if (typeof named === 'string' && !target) return
    for (const ws of clients) {
      if (ws.readyState !== 1) continue
      if (!canAccessChannel(ws.principal, channel, ws.surface).allowed) continue
      if (requestId && owner !== ws.clientId) continue
      const subscriptions = ws.subscriptions.get(channel)
      if (!subscriptions?.length) continue
      const subscriptionScope = { ...scope }
      delete subscriptionScope.clientId
      if (requestId || target !== undefined) {
        // 接收方已经唯一确定(确认 / 提问的归属连接, 或事件点名的连接), 不再看范围键的归属。
        // 确认 / 提问: 归属连接订阅了这个通道就收; 点名的范围事件: 它的订阅范围还要罩得住这个事件。
        if (
          !requestId &&
          (target !== ws ||
            !subscriptions.some((subscription) => subscriptionCovers(subscription, scope)))
        )
          continue
        // 普通事件(含点名的范围事件)保持原帧形状；仅确认 / 提问这类定向事件在帧上附加 clientId，data 原样不改。
        ws.send(
          JSON.stringify(
            requestId
              ? { type: 'event', channel, data: payload, clientId: ws.clientId }
              : { type: 'event', channel, data: payload },
          ),
        )
        continue
      }
      const connectionStableId = ws.stableClientId ?? ws.clientId
      let ownedElsewhere = false
      let ownedByThis = false
      let hasUnknownScope = false
      for (const key of ['sessionId', 'runId', 'taskId', 'agentId'] as const) {
        const value = scope[key]
        if (!value) continue
        const scopeOwner = scopeOwners.get(`${key}\u0000${value}`)
        if (!scopeOwner) {
          hasUnknownScope = true
          continue
        }
        if (scopeOwner.clientId !== connectionStableId) {
          ownedElsewhere = true
          break
        }
        ownedByThis = true
      }
      if (ownedElsewhere) continue
      if (
        !(ownedByThis && !hasUnknownScope) &&
        !subscriptions.some((subscription) => subscriptionMatches(subscription, subscriptionScope))
      )
        continue
      // 普通事件保持原帧形状；仅定向事件附加 clientId，data 原样不改。
      ws.send(JSON.stringify({ type: 'event', channel, data: payload }))
    }
  })

  const clientIp = (req: IncomingMessage) => req.socket.remoteAddress || ''

  const requestTokens = (req: IncomingMessage, url: URL): string[] => {
    if (opts.bootstrapOnlyToken && url.pathname !== '/bootstrap') {
      return tokensFromRequest(
        { headers: { cookie: req.headers.cookie } } as IncomingMessage,
        tokenCookieName,
      )
    }
    return tokensFromRequest(req, tokenCookieName)
  }

  const admit = (req: IncomingMessage, res?: http.ServerResponse): boolean => {
    const url = parseRequestUrl(req)
    if (!url) {
      if (res) write(res, 400, 'bad request target', 'text/plain; charset=utf-8')
      return false
    }
    if (opts.bootstrapOnlyToken && url.pathname === '/bootstrap' && bootstrapTokenConsumed) {
      if (res) write(res, 403, 'bootstrap token already consumed', 'text/plain; charset=utf-8')
      return false
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      if (res) write(res, 403, 'cross-site request denied', 'text/plain; charset=utf-8')
      return false
    }
    const ip = clientIp(req)
    if (opts.bind === 'loopback' && req.headers.host) {
      try {
        const host = new URL(`http://${req.headers.host}`)
        if (
          host.hostname !== '127.0.0.1' &&
          host.hostname !== 'localhost' &&
          host.hostname !== '[::1]'
        ) {
          if (res) write(res, 403, 'host denied', 'text/plain; charset=utf-8')
          return false
        }
      } catch {
        if (res) write(res, 400, 'bad host', 'text/plain; charset=utf-8')
        return false
      }
    }
    if (!remoteAllowed(ip, opts.bind, currentPrefixes())) {
      if (res) write(res, 403, 'source denied', 'text/plain; charset=utf-8')
      return false
    }
    if (!originAllowed(req, opts.protocol, opts.allowedOrigins) && req.headers.origin) {
      if (res) write(res, 403, 'origin denied', 'text/plain; charset=utf-8')
      return false
    }
    if (guard.blocked(ip)) {
      if (res) write(res, 429, 'too many attempts', 'text/plain; charset=utf-8')
      return false
    }
    // batch251:几份凭据里有一份对就放行——以前只比第一份,书签里过期的 ?k= 会盖过浏览器
    // 记住的有效 Cookie(401),还给这台设备记一次失败。只有全不对才算失败。
    const presentedTokens = requestTokens(req, url)
    const regularTokenValid = presentedTokens.some((presented) =>
      tokensMatch(presented, opts.token),
    )
    const ownerTokenPresented = Boolean(
      opts.ownerToken &&
        presentedTokens.some((presented) => tokensMatch(presented, opts.ownerToken as string)),
    )
    if (ownerTokenPresented && !regularTokenValid && !isLoopbackAddress(ip)) {
      if (res) write(res, 403, 'owner credential is loopback-only', 'text/plain; charset=utf-8')
      return false
    }
    if (!regularTokenValid && !ownerTokenPresented) {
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

  const connectionPrincipal = (req: IncomingMessage, url: URL): WebUiPrincipal | undefined => {
    const presented = requestTokens(req, url)
    if (
      opts.ownerToken &&
      isLoopbackAddress(clientIp(req)) &&
      presented.some((token) => tokensMatch(token, opts.ownerToken as string))
    ) {
      return 'web-admin'
    }
    const hosted = opts.principalForRequest?.(req)
    if (hosted) return isWebUiPrincipal(hosted) ? hosted : undefined
    const requested = url.searchParams.get('principal')
    if (!requested) return 'teacher'
    // admin 不是浏览器可自选的权限；内部宿主只能通过上面的可信解析器授予。
    return requested === 'readonly' || requested === 'teacher' ? requested : undefined
  }

  const onRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    // batch97: 畸形请求目标先于鉴权安全解析 — 原 new URL 抛错无守卫,
    // 未鉴权请求即可 uncaughtException 且响应永挂连接泄漏。
    const url = parseRequestUrl(req)
    if (!url) {
      write(res, 400, 'bad request target', 'text/plain; charset=utf-8')
      return
    }
    if (!admit(req, res)) return
    const principal = connectionPrincipal(req, url)
    if (!principal) {
      write(res, 403, 'principal denied', 'text/plain; charset=utf-8')
      return
    }
    const appendCookie = (cookie: string): void => {
      const existing = res.getHeader('Set-Cookie')
      const cookies = Array.isArray(existing) ? existing : existing ? [String(existing)] : []
      res.setHeader('Set-Cookie', [...cookies, cookie])
    }
    let requestClientId =
      opts.clientIdForRequest?.(req) || clientIdFromRequest(req, opts.token, clientCookieName)
    if (!requestClientId) {
      requestClientId = randomUUID()
      appendCookie(clientIdCookie(requestClientId, opts.token, clientCookieName))
    }
    const fromQuery = url.searchParams.get('k')
    const mayRefreshFromQuery = !opts.bootstrapOnlyToken || url.pathname === '/bootstrap'
    if (mayRefreshFromQuery && fromQuery && tokensMatch(fromQuery, opts.token)) {
      appendCookie(sessionCookie(opts.token, opts.protocol === 'https', tokenCookieName))
    } else if (
      mayRefreshFromQuery &&
      fromQuery &&
      opts.ownerToken &&
      tokensMatch(fromQuery, opts.ownerToken)
    ) {
      appendCookie(sessionCookie(opts.ownerToken, opts.protocol === 'https', tokenCookieName))
    }
    if (url.pathname === '/bootstrap' && req.method === 'GET') {
      if (opts.bootstrapOnlyToken) bootstrapTokenConsumed = true
      res.writeHead(303, { Location: '/', ...securityHeaders(), ...opts.extraSecurityHeaders })
      res.end()
      return
    }
    if (url.pathname === '/download' && (req.method === 'GET' || req.method === 'HEAD')) {
      const ticket = url.searchParams.get('ticket') || ''
      if (!ticket) {
        write(res, 400, 'missing download ticket', 'text/plain; charset=utf-8')
        return
      }
      await getDownloadService().serve(ticket, req, res, requestClientId)
      return
    }
    const printDownload = /^\/downloads\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
    if (printDownload && req.method === 'GET') {
      let consumed: ReturnType<typeof printService.consumeDownload> | undefined
      try {
        consumed = printService.consumeDownload(printDownload[1], requestClientId)
        res.writeHead(200, {
          'Content-Type': consumed.mimeType,
          'Content-Disposition': contentDisposition(consumed.fileName),
          'Content-Length': consumed.bytes,
          ...securityHeaders(),
          ...opts.extraSecurityHeaders,
        })
        await new Promise<void>((resolve, reject) => {
          const stream = createReadStream(consumed?.filePath ?? '')
          stream.on('error', reject)
          res.on('error', reject)
          stream.on('end', () => resolve())
          stream.pipe(res)
        })
      } catch {
        if (!res.headersSent) {
          write(res, 404, 'download task not found or expired', 'text/plain; charset=utf-8')
        } else {
          res.destroy()
        }
      } finally {
        if (consumed) await printService.releaseDownload(printDownload[1])
      }
      return
    }
    if (opts.labApply && url.pathname.startsWith('/lab-apply/')) {
      await serveLabApply(url.pathname, req, res, opts.labApply, write)
      return
    }
    if (await imProxy.handleRequest(req, res)) return
    if (url.pathname === '/ws') {
      write(res, 426, 'upgrade required', 'text/plain; charset=utf-8')
      return
    }
    if (url.pathname === '/upload') {
      if (principal === 'readonly') {
        write(res, 403, 'readonly principal cannot upload', 'text/plain; charset=utf-8')
        return
      }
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
            // 收完顺手清一次旧文件(有间隔,不会每收一次就扫全目录)
            void uploadPruner.sweep(opts.protectedUploads ?? [])
            const ownerClientId = requestClientId
            const fileId = newFileId()
            await registerUploadedFile({
              fileId,
              absolutePath: result.path,
              ownerClientId,
              uploadsDir: opts.uploadsDir,
              name: result.name,
              size: result.size,
            })
            write(
              res,
              200,
              JSON.stringify({
                success: true,
                fileId,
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
      void proxyDev(req, res, opts.devProxyUrl, opts.extraSecurityHeaders)
      return
    }
    // 只有远程访问的网关固定 surface: 'remote-web'(局域网面与内部 Host 不传):缓存与压缩只在那儿启用。
    serveStatic(
      req,
      res,
      opts.rendererRoot,
      url.pathname,
      opts.extraSecurityHeaders,
      opts.surface === 'remote-web',
    )
  }

  const servers: Array<http.Server | https.Server> = []
  const wss = new WebSocketServer({ noServer: true })

  const onUpgrade = async (
    req: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ) => {
    // batch97: 畸形升级目标安全断连(与 onRequest 同口径,零 uncaught)
    const url = parseRequestUrl(req)
    if (!url) {
      socket.destroy()
      return
    }
    if (!admit(req)) {
      const status = req.headers['sec-fetch-site'] === 'cross-site' ? 403 : 401
      socket.write(`HTTP/1.1 ${status} Forbidden\r\nConnection: close\r\n\r\n`)
      socket.destroy()
      return
    }
    try {
      if (await imProxy.handleUpgrade(req, socket, head)) return
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== '/ws') {
      if (opts.devProxyUrl) {
        proxyDevUpgrade(req, socket, head, opts.devProxyUrl)
        return
      }
      socket.destroy()
      return
    }
    const principal = connectionPrincipal(req, url)
    if (!principal) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, principal)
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
    const principal = isWebUiPrincipal(args[2]) ? args[2] : 'teacher'
    const request = args[1] as IncomingMessage
    const connection = Object.assign(ws, {
      principal,
      surface: opts.surfaceForRequest?.(request, principal) ?? opts.surface ?? 'remote-web',
      loopback: isLoopbackAddress(request.socket.remoteAddress),
      clientId: randomUUID(),
      stableClientId:
        opts.clientIdForRequest?.(request) ||
        clientIdFromRequest(request, opts.token, clientCookieName) ||
        randomUUID(),
      subscriptions: new Map<string, EventSubscription[]>(),
      lastSeen: Date.now(),
    }) as GatewayConnection
    if (closing) {
      // 握手刚完成就赶上关停:直接断开,不入表
      try {
        ws.terminate()
      } catch {
        /* ignore */
      }
      return
    }
    clients.add(connection)
    connection.send(
      JSON.stringify({
        type: 'hello',
        principal: connection.principal,
        surface: connection.surface,
        capabilities: [...capabilitiesFor(connection.principal, connection.surface)],
        clientId: connection.clientId,
        generation: ++connectionGeneration,
      }),
    )
    connection.send(
      JSON.stringify({
        type: 'snapshot',
        generation: connectionGeneration,
        capabilities: [...capabilitiesFor(connection.principal, connection.surface)],
        serverTime: Date.now(),
      }),
    )
    // batch248:连接上没挂 error 监听——手机断网、协议出错时 ws 往连接上抛 error,
    // 没人接就成了未捕获异常(主进程的全局兜底会记一条,但没必要走到那一步)。
    // 这类错误之后连接自己会关,不用记日志。
    connection.on('error', () => {
      /* 连接自己会关 */
    })
    connection.on('message', (...msg: unknown[]) => {
      // batch248:关停已开始就不再处理——编排层此时已把 handle 置空、界面显示「未监听」
      if (closing) return
      void handleWsMessage(
        connection,
        String(msg[0]),
        responseOwners,
        scopeOwners,
        opts.uploadsDir,
        inFlight,
        idempotency,
      ).catch((err) => {
        log(
          'warn',
          'webui',
          `WS message failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
    })
    connection.on('close', () => {
      clients.delete(connection)
      inFlight.delete(connection)
      for (const [key, value] of scopeOwners) {
        if (
          value.clientId === connection.clientId ||
          value.clientId === connection.stableClientId
        ) {
          scopeOwners.delete(key)
        }
      }
      for (const [requestId, owner] of responseOwners) {
        if (owner === connection.clientId) responseOwners.delete(requestId)
      }
    })
  })

  const heartbeat = setInterval(() => {
    const now = Date.now()
    for (const [key, value] of scopeOwners) {
      if (now - value.at > 10 * 60_000) scopeOwners.delete(key)
    }
    for (const ws of clients) {
      if (now - ws.lastSeen > 90_000) {
        try {
          ws.terminate()
        } catch {
          /* 连接已关闭 */
        }
        continue
      }
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', at: now }))
    }
  }, 30_000)
  heartbeat.unref?.()

  function proxyDevUpgrade(
    req: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
    devProxyUrl: string,
  ): void {
    const base = new URL(devProxyUrl)
    const target = new URL(req.url || '/', base)
    if (target.origin !== base.origin) {
      socket.destroy()
      return
    }
    const upstream = http.request({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    })
    upstream.on('upgrade', (res, upstreamSocket, upstreamHead) => {
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\n${Object.entries(res.headers)
          .map(([key, value]) => `${key}: ${value}`)
          .join('\r\n')}\r\n\r\n`,
      )
      if (upstreamHead.length) upstreamSocket.write(upstreamHead)
      if (head.length) socket.write(head)
      socket.pipe(upstreamSocket).pipe(socket)
    })
    upstream.on('response', (res) => {
      socket.end(`HTTP/1.1 ${res.statusCode || 502} Bad Gateway\r\nConnection: close\r\n\r\n`)
      res.resume()
    })
    upstream.on('error', () => socket.destroy())
    req.pipe(upstream)
  }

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
      clearInterval(heartbeat)
      imProxy.close()
      void getDownloadService().dispose()
      scopeOwners.clear()
      idempotency.clear()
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

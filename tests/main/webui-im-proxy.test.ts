import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { DshImWebHost } from '../../src/main/services/dsh/im-host'
import { createDshImProxy, type DshImProxy } from '../../src/main/services/webui/im-proxy'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.()
})

function fakeHost(raw: string | null, phase = 'ready', generation = 1): DshImWebHost {
  return {
    status: () => ({ phase, generation, attempt: 0, ready: phase === 'ready' }),
    getUpstreamUrl: () => raw,
  } as unknown as DshImWebHost
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function serveProxy(
  proxy: DshImProxy,
): Promise<{ url: string; outside: ReturnType<typeof vi.fn> }> {
  const outside = vi.fn()
  const server = createServer((req, res) => {
    void proxy.handleRequest(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404)
        res.end('outside')
      }
    })
  })
  server.on('upgrade', (req, socket, head) => {
    void proxy.handleUpgrade(req, socket as Duplex, head).then((handled) => {
      if (!handled) {
        outside()
        socket.destroy()
      }
    })
  })
  const url = await listen(server)
  cleanups.push(async () => {
    proxy.close()
  })
  return { url, outside }
}

/** dsh web 的 401 原文(browser-auth.ts writeUnauthorized)。 */
const DSH_UNAUTHORIZED = 'dsh web authentication required; reopen the URL printed by dsh web.\n'
/** 名字里带着 authority 哈希;这里用任意一个合法名字。 */
const AUTH_COOKIE = 'dsh-auth-QjdKcmZ4YWs='

interface FakeDshWeb {
  server: Server
  url: string
  seen: Array<{
    url?: string
    cookie?: string
    method?: string
    origin?: string
    referer?: string
  }>
  mints: () => number
  /** 上游换了签名密钥:已发的 Cookie 一律失效,下一次 token 交换才重新发。 */
  invalidateSessions: () => void
  /** 启动 token 失效(宿主地址过期)。 */
  rejectToken: (value: boolean) => void
}

/**
 * 假的 dsh web:GET / 带有效 token → 303 ./ + Set-Cookie dsh-auth-*;
 * 其余请求只认这枚 Cookie,否则 401。与 browser-auth.ts 的 authorizeIndex / isAuthenticated 同口径。
 */
function fakeDshWeb(
  options: { token?: string; onAuthorized?: (req: IncomingMessage, res: ServerResponse) => void } = {},
): FakeDshWeb {
  const token = options.token ?? 'launch-secret'
  const seen: FakeDshWeb['seen'] = []
  let mints = 0
  let reject = false
  let current = ''
  const server = createServer((req, res) => {
    seen.push({
      url: req.url,
      cookie: req.headers.cookie,
      method: req.method,
      origin: req.headers.origin,
      referer: req.headers.referer,
    })
    const url = new URL(req.url ?? '/', 'http://dsh.test')
    if (url.searchParams.has('token')) {
      if (
        req.method === 'GET' &&
        url.pathname === '/' &&
        url.searchParams.getAll('token').length === 1 &&
        !reject &&
        url.searchParams.get('token') === token
      ) {
        mints += 1
        current = `v1.session.${mints}`
        res.writeHead(303, {
          location: './',
          'set-cookie': `${AUTH_COOKIE}=${current}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict`,
        })
        res.end()
        return
      }
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(DSH_UNAUTHORIZED)
      return
    }
    const cookies = (req.headers.cookie ?? '').split(/;\s*/)
    if (!cookies.includes(`${AUTH_COOKIE}=${current}`)) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(DSH_UNAUTHORIZED)
      return
    }
    if (options.onAuthorized) {
      options.onAuthorized(req, res)
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>dsh</title>')
  })
  const handle: FakeDshWeb = {
    server,
    url: '',
    seen,
    mints: () => mints,
    invalidateSessions: () => {
      current = 'v1.revoked'
    },
    rejectToken: (value: boolean) => {
      reject = value
    },
  }
  return handle
}

async function startFakeDshWeb(
  options: Parameters<typeof fakeDshWeb>[0] = {},
): Promise<FakeDshWeb> {
  const handle = fakeDshWeb(options)
  handle.url = await listen(handle.server)
  return handle
}

function proxyFor(upstream: FakeDshWeb, extra: { externalBasePath?: string } = {}) {
  return createDshImProxy({
    getHost: () => fakeHost(`${upstream.url}/?token=${'launch-secret'}`, 'ready'),
    ...extra,
  })
}

describe('createDshImProxy — 主进程托管上游会话', () => {
  it('首次打开 /im/:主进程用启动 token 换会话,浏览器直接拿到页面,登录 Cookie 与 token 都不下发', async () => {
    const upstream = await startFakeDshWeb()
    const f = await serveProxy(proxyFor(upstream))

    const first = await fetch(`${f.url}/im/?x=1`, {
      headers: { cookie: 'sid=1', origin: f.url, referer: `${f.url}/im/` },
    })
    expect(first.status).toBe(200)
    expect(await first.text()).toContain('<title>dsh</title>')
    // 登录 Cookie 只留在主进程;其它 Cookie(非 dsh-auth)照常透传。
    expect(first.headers.get('set-cookie')).toBeNull()
    expect(upstream.mints()).toBe(1)
    // 换会话:GET /?token=…;真正转发的那一条带着换来的 Cookie 与浏览器自己的其它 Cookie。
    expect(upstream.seen[0]?.url).toBe('/?token=launch-secret')
    expect(upstream.seen[0]?.cookie).toBeUndefined()
    expect(upstream.seen[1]?.url).toBe('/?x=1')
    expect(upstream.seen[1]?.cookie).toBe(`sid=1; ${AUTH_COOKIE}=v1.session.1`)
    expect(upstream.seen[1]?.origin).toBe(upstream.url)
    expect(upstream.seen[1]?.referer).toBe(`${upstream.url}/`)
    expect(first.url).toBe(`${f.url}/im/?x=1`)
  })

  it('浏览器不带 Cookie 重访(中继会洗掉 Cookie 头)仍能打开,不再重复换会话', async () => {
    const upstream = await startFakeDshWeb()
    const f = await serveProxy(proxyFor(upstream))

    expect((await fetch(`${f.url}/im/`)).status).toBe(200)
    expect((await fetch(`${f.url}/im/`)).status).toBe(200)
    expect(upstream.mints()).toBe(1)
    expect(upstream.seen.at(-1)?.cookie).toBe(`${AUTH_COOKIE}=v1.session.1`)
  })

  it('批量加载地址 /plugins/??包a,包b&rev=… 的查询串按字节透传;浏览器自带的 token 参数才被丢弃', async () => {
    const upstream = await startFakeDshWeb()
    const f = await serveProxy(proxyFor(upstream))

    // dsh 前端就是这样成批拉插件脚本的。查询串一旦经 searchParams 重排,逗号 / 斜杠 / @ 会被
    // 编成百分号编码,上游认不出这批插件——面板只剩空壳。
    const combo = '/im/plugins/??@deepseek-ai/dsh-client-modules/client.js,eaa-dsh-im-panel/client.js&rev=d457a65e3ae6'
    expect((await fetch(`${f.url}${combo}`)).status).toBe(200)
    expect(upstream.seen.at(-1)?.url).toBe(
      '/plugins/??@deepseek-ai/dsh-client-modules/client.js,eaa-dsh-im-panel/client.js&rev=d457a65e3ae6',
    )

    const mixed = '/im/api/state?token=leaked&x=1&token=again'
    expect((await fetch(`${f.url}${mixed}`)).status).toBe(200)
    expect(upstream.seen.at(-1)?.url).toBe('/api/state?x=1')
  })

  it('浏览器带着旧端口的 dsh-auth Cookie 不再触发 401;旧 Cookie 不转给上游', async () => {
    const upstream = await startFakeDshWeb()
    const f = await serveProxy(proxyFor(upstream))

    const response = await fetch(`${f.url}/im/`, {
      headers: { cookie: `dsh-auth-OLDPORT=stale-value; sid=1; ea_internal_k=secret` },
    })
    expect(response.status).toBe(200)
    const forwarded = upstream.seen.at(-1)?.cookie ?? ''
    expect(forwarded).not.toContain('OLDPORT')
    expect(forwarded).not.toContain('ea_internal_k')
    expect(forwarded).toContain(`${AUTH_COOKIE}=v1.session.1`)
    // 旧 Cookie 在浏览器里顺手清掉,免得越攒越多。
    const expired = (response.headers.getSetCookie?.() ?? []).join('|')
    expect(expired).toContain('dsh-auth-OLDPORT=;')
    expect(expired).toMatch(/Max-Age=0/i)
  })

  it('接口与静态子资源自动带上会话 Cookie,浏览器自带的 dsh-auth-* 一律替换', async () => {
    const upstream = await startFakeDshWeb({
      onAuthorized: (req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ path: req.url }))
      },
    })
    const f = await serveProxy(proxyFor(upstream))

    const api = await fetch(`${f.url}/im/api/messages`, {
      headers: { cookie: `${AUTH_COOKIE}=v1.forged; sid=1` },
    })
    expect(api.status).toBe(200)
    expect(upstream.seen.at(-1)?.url).toBe('/api/messages')
    expect(upstream.seen.at(-1)?.cookie).toBe(`sid=1; ${AUTH_COOKIE}=v1.session.1`)
    expect(upstream.mints()).toBe(1)
  })

  it('上游会话失效(401)时清缓存重新换一次并重试请求', async () => {
    const upstream = await startFakeDshWeb()
    const f = await serveProxy(proxyFor(upstream))
    expect((await fetch(`${f.url}/im/`)).status).toBe(200)

    upstream.invalidateSessions()
    const retry = await fetch(`${f.url}/im/api/messages`)
    expect(retry.status).toBe(200)
    expect(upstream.mints()).toBe(2)
    expect(upstream.seen.at(-1)?.cookie).toBe(`${AUTH_COOKIE}=v1.session.2`)
  })

  it('启动 token 也失效时给出可读的 502,不无限重试', async () => {
    const upstream = await startFakeDshWeb()
    upstream.rejectToken(true)
    const f = await serveProxy(proxyFor(upstream))

    for (let i = 0; i < 3; i += 1) {
      const response = await fetch(`${f.url}/im/`)
      expect(response.status).toBe(502)
      expect(await response.text()).toContain('dsh-im session unavailable')
    }
    // 每个请求只试一次换会话,上游持续拒绝时不会打成风暴。
    expect(upstream.seen.filter((entry) => entry.url?.startsWith('/?token='))).toHaveLength(3)
  })

  it('远程面的安全头套到被代理的 /im/ 上要改三处:去掉 X-Frame-Options、frame-ancestors 放开到同源、script-src 补 unsafe-inline/unsafe-eval;其余指令原样;错误响应同样可嵌', async () => {
    const upstream = await startFakeDshWeb()
    const proxy = createDshImProxy({
      getHost: () => fakeHost(`${upstream.url}/?token=launch-secret`, 'ready'),
      externalBasePath: '/app/dev_1',
      extraSecurityHeaders: {
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'sha256-abc='; connect-src 'self'; frame-ancestors 'none'; object-src 'none'",
        'X-Content-Type-Options': 'nosniff',
      },
    })
    const f = await serveProxy(proxy)

    // 面板就是被应用页面嵌进 iframe 的这一份文档:带 DENY / 'none' 浏览器会拒绝显示;
    // dsh 页面有自己的内联脚本且用到 eval,script-src 只认应用的哈希会把它拦成空壳。
    const page = await fetch(`${f.url}/im/`)
    expect(page.status).toBe(200)
    expect(page.headers.get('x-frame-options')).toBeNull()
    expect(page.headers.get('content-security-policy')).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'self'; frame-ancestors 'self'; object-src 'none'",
    )
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')

    // 换不到会话时的 502 也要能被嵌:面板靠读 iframe 文档里的报错文本换成中文提示。
    upstream.invalidateSessions()
    upstream.rejectToken(true)
    const failed = await fetch(`${f.url}/im/`)
    expect(failed.status).toBe(502)
    expect(await failed.text()).toContain('dsh-im session unavailable')
    expect(failed.headers.get('x-frame-options')).toBeNull()
    expect(failed.headers.get('content-security-policy')).toContain("frame-ancestors 'self'")
  })

  it('宿主重启换了端口与 token 后自动改用新上游的会话', async () => {
    const first = await startFakeDshWeb()
    const second = await startFakeDshWeb({ token: 'launch-secret-2' })
    let upstreamUrl = `${first.url}/?token=launch-secret`
    const proxy = createDshImProxy({ getHost: () => fakeHost(upstreamUrl) })
    const f = await serveProxy(proxy)

    expect((await fetch(`${f.url}/im/`)).status).toBe(200)
    expect(first.mints()).toBe(1)

    upstreamUrl = `${second.url}/?token=launch-secret-2`
    expect((await fetch(`${f.url}/im/`)).status).toBe(200)
    expect(second.mints()).toBe(1)
    expect(second.seen.at(-1)?.cookie).toBe(`${AUTH_COOKIE}=v1.session.1`)
    expect(first.seen).toHaveLength(2)
  })

  it('外部前缀(远程面 /app/<id>)下,重定向与 Cookie Path 映射到外部路径', async () => {
    const upstream = await startFakeDshWeb({
      onAuthorized: (req, res) => {
        if (req.url?.startsWith('/start')) {
          res.writeHead(302, {
            location: '/next?ok=1',
            'set-cookie': ['session=abc; Path=/; HttpOnly; SameSite=Strict', 'pref=1; Path=/sub'],
          })
          res.end()
        } else if (req.url?.startsWith('/next')) {
          if (!req.headers.cookie?.includes('session=abc')) {
            res.writeHead(401)
            res.end()
            return
          }
          res.end('next-ok')
        } else {
          // 这条用例只会打到 /start 与 /next。别的路径不回显请求地址:不带 content-type 的回显
          // 会被当成可嗅探的 HTML,CodeQL 判成反射型 XSS;打到了什么路径去看 upstream.seen。
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('unexpected path')
        }
      },
    })
    const f = await serveProxy(
      proxyFor(upstream, { externalBasePath: '/app/dev_1-x' }),
    )

    const inside = await fetch(`${f.url}/im/start`, { redirect: 'manual' })
    expect(inside.status).toBe(302)
    // 中继只按 /app/<id>/… 路由;丢了这个前缀浏览器会被带到中继的 404。
    expect(inside.headers.get('location')).toBe('/app/dev_1-x/im/next?ok=1')
    const cookies = inside.headers.getSetCookie()
    expect(cookies.join('|')).toContain('Path=/app/dev_1-x/im/;')
    expect(cookies.join('|')).toContain('Path=/app/dev_1-x/im/sub')
    const next = await fetch(`${f.url}/im/next?ok=1`, {
      headers: { cookie: 'session=abc' },
      redirect: 'manual',
    })
    expect(next.status).toBe(200)
    expect(await next.text()).toBe('next-ok')
  })

  it('跨源请求一律 403,且不会为了它去碰上游', async () => {
    const upstream = await startFakeDshWeb()
    const f = await serveProxy(proxyFor(upstream))

    const crossOrigin = await fetch(`${f.url}/im/api/messages`, {
      headers: { origin: 'https://evil.example' },
    })
    expect(crossOrigin.status).toBe(403)
    expect(upstream.seen).toHaveLength(0)
    const outside = await fetch(`${f.url}/important`)
    expect(await outside.text()).toBe('outside')
  })

  it('跨源重定向拒绝且不请求外站;同源重定向把 Set-Cookie 留给浏览器', async () => {
    let externalHits = 0
    const external = createServer((_req, res) => {
      externalHits += 1
      res.end('external')
    })
    const externalUrl = `${await listen(external)}/login`
    const openExternal = vi.fn()
    const upstream = await startFakeDshWeb({
      onAuthorized: (req, res) => {
        if (req.url?.startsWith('/external')) {
          res.writeHead(302, { location: externalUrl })
          res.end()
          return
        }
        res.writeHead(302, { location: '/next?ok=1' })
        res.end()
      },
    })
    const f = await serveProxy(
      createDshImProxy({
        getHost: () => fakeHost(`${upstream.url}/?token=launch-secret`),
        openExternal,
      }),
    )

    const blocked = await fetch(`${f.url}/im/external`)
    expect(blocked.status).toBe(403)
    expect(openExternal).toHaveBeenCalledWith(externalUrl)
    expect(externalHits).toBe(0)
    const inside = await fetch(`${f.url}/im/anywhere`, { redirect: 'manual' })
    expect(inside.status).toBe(302)
    expect(inside.headers.get('location')).toBe('/im/next?ok=1')
    expect(inside.headers.get('set-cookie')).toBeNull()
  })

  it('非内部上游或未 ready 的 Host 不能被代理', async () => {
    for (const [raw, phase] of [
      ['http://10.0.0.1:3000/?token=x', 'ready'],
      ['https://example.com/?token=x', 'ready'],
      ['http://user:pass@127.0.0.1:3000/', 'ready'],
      ['http://127.0.0.1:3000/?token=x', 'opening'],
    ] as const) {
      const proxy = createDshImProxy({ getHost: () => fakeHost(raw, phase) })
      const server = createServer((req, res) => {
        void proxy.handleRequest(req, res)
      })
      const url = await listen(server)
      try {
        const response = await fetch(`${url}/im/`)
        expect(response.status).toBe(phase === 'ready' ? 502 : 503)
      } finally {
        proxy.close()
      }
    }
  })

  it('外部前缀只接受单段 /app/<id> 形式,拒绝带查询、片段或域名的值', () => {
    for (const bad of [
      'https://evil.example',
      '/app/dev?x=1',
      '/app/dev#frag',
      '/app/../etc',
      'app/dev',
      '/app/',
      '//evil.example/app/dev',
    ]) {
      expect(() =>
        createDshImProxy({
          getHost: () => fakeHost(null),
          externalBasePath: bad,
        }),
      ).toThrow()
    }
    expect(() =>
      createDshImProxy({ getHost: () => fakeHost(null), externalBasePath: '' }),
    ).not.toThrow()
  })
})

describe('createDshImProxy — WebSocket 升级', () => {
  it('升级请求自动带上会话 Cookie(必要时先在主进程换会话),只代理固定前缀', async () => {
    let upgradeCookie = ''
    let upgradeUrl = ''
    const upstream = await startFakeDshWeb()
    const upstreamWss = new WebSocketServer({ noServer: true })
    upstream.server.on('upgrade', (req, socket, head) => {
      upgradeUrl = req.url ?? ''
      upgradeCookie = String(req.headers.cookie ?? '')
      const cookies = upgradeCookie.split(/;\s*/)
      if (!cookies.includes(`${AUTH_COOKIE}=v1.session.1`)) {
        socket.destroy()
        return
      }
      upstreamWss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('message', (data) => ws.send(data))
      })
    })
    cleanups.push(() => {
      for (const client of upstreamWss.clients) client.terminate()
      upstreamWss.close()
      return Promise.resolve()
    })
    const f = await serveProxy(proxyFor(upstream))

    const ws = new WebSocket(`ws://127.0.0.1:${new URL(f.url).port}/im/socket?room=1`, {
      headers: { cookie: 'session=abc' },
    })
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve)
        ws.once('error', reject)
      })
      expect(upgradeUrl).toBe('/socket?room=1')
      // 浏览器的 Cookie 被中继洗掉也没关系:会话 Cookie 由主进程补上。
      expect(upgradeCookie).toBe(`session=abc; ${AUTH_COOKIE}=v1.session.1`)
      expect(upstream.mints()).toBe(1)
      const echo = new Promise<string>((resolve) => ws.once('message', (data) => resolve(String(data))))
      ws.send('ping')
      expect(await echo).toBe('ping')
    } finally {
      ws.terminate()
    }

    const blocked = new WebSocket(`ws://127.0.0.1:${new URL(f.url).port}/outside`, {
      headers: { cookie: 'session=abc' },
    })
    await new Promise<void>((resolve, reject) => {
      blocked.once('open', () => reject(new Error('outside upgrade must fail')))
      blocked.once('error', resolve)
    })
    expect(f.outside).toHaveBeenCalledTimes(1)
    expect(upgradeUrl).toBe('/socket?room=1')
  })
})

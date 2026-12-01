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

function fakeHost(raw: string | null, phase = 'ready'): DshImWebHost {
  return {
    status: () => ({ phase, generation: 1, attempt: 0, ready: phase === 'ready' }),
    getUpstreamUrl: () => raw,
  } as unknown as DshImWebHost
}

async function fixture(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  openExternal?: (url: string) => void,
) {
  const upstream = createServer(handler)
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())))
  const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  const actualHost = fakeHost(`${upstreamUrl}/?token=internal-secret`)
  const proxy = createDshImProxy({ getHost: () => actualHost, openExternal })
  const server = createServer((req, res) => {
    void proxy.handleRequest(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404)
        res.end('outside')
      }
    })
  })
  server.on('upgrade', (req, socket, head) => {
    void proxy.handleUpgrade(req, socket as Duplex, head)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    proxy.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { proxy, server, upstream, upstreamUrl, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

describe('createDshImProxy', () => {
  it('固定 /im 前缀映射，只有根入口追加内部 token', async () => {
    const seen: Array<{ url?: string; cookie?: string; origin?: string; referer?: string }> = []
    const f = await fixture((req, res) => {
      seen.push({
        url: req.url,
        cookie: req.headers.cookie,
        origin: req.headers.origin,
        referer: req.headers.referer,
      })
      res.writeHead(200, { 'set-cookie': ['session=abc; Path=/; HttpOnly; SameSite=Strict; Secure; Domain=127.0.0.1'] })
      res.end('ok')
    })
    const root = await fetch(`${f.url}/im/?x=1`, {
      headers: { cookie: 'sid=1', origin: f.url, referer: `${f.url}/im/` },
    })
    expect(await root.text()).toBe('ok')
    expect(root.headers.get('set-cookie')).toContain('session=abc')
    expect(root.headers.get('set-cookie')).not.toMatch(/Domain=/i)
    expect(root.headers.get('set-cookie')).not.toMatch(/Secure/i)
    expect(root.headers.get('set-cookie')).toContain('Path=/im/')
    expect(seen[0]).toMatchObject({
      url: '/?x=1&token=internal-secret',
      cookie: 'sid=1',
      origin: f.upstreamUrl,
      referer: `${f.upstreamUrl}/`,
    })

    await fetch(`${f.url}/im/?x=1`, { headers: { cookie: 'dsh-auth-1=ok; ea_k=webui' } })
    expect(seen[1]?.url).toBe('/?x=1')
    expect(seen[1]?.cookie).toBe('dsh-auth-1=ok')

    const crossOrigin = await fetch(`${f.url}/im/api/messages`, {
      headers: { origin: 'https://evil.example' },
    })
    expect(crossOrigin.status).toBe(403)
    expect(seen).toHaveLength(2)

    await fetch(`${f.url}/im/api/messages`)
    expect(seen[2]?.url).toBe('/api/messages')
    const outside = await fetch(`${f.url}/important`)
    expect(await outside.text()).toBe('outside')
    expect(seen).toHaveLength(3)
  })

  it('内部重定向返回浏览器并保留 Cookie；跨源重定向拒绝且不请求外站', async () => {
    let externalHits = 0
    const external = createServer((_req, res) => {
      externalHits += 1
      res.end('external')
    })
    await new Promise<void>((resolve) => external.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => external.close(() => resolve())))
    const externalUrl = `http://127.0.0.1:${(external.address() as AddressInfo).port}/login`
    const openExternal = vi.fn()
    const f = await fixture((req, res) => {
      if (req.url?.startsWith('/start')) {
        res.writeHead(302, {
          location: '/next?ok=1',
          'set-cookie': 'session=abc; Path=/; HttpOnly; SameSite=Strict',
        })
        res.end()
      } else if (req.url?.startsWith('/next')) {
        if (!req.headers.cookie?.includes('session=abc')) {
          res.writeHead(302, { location: '/start' })
          res.end()
          return
        }
        res.end('next-ok')
      } else if (req.url?.startsWith('/external')) {
        res.writeHead(302, { location: externalUrl })
        res.end()
      } else {
        res.end(req.url)
      }
    }, openExternal)
    const inside = await fetch(`${f.url}/im/start`, { redirect: 'manual' })
    expect(inside.status).toBe(302)
    expect(inside.headers.get('location')).toBe('/im/next?ok=1')
    expect(inside.headers.get('set-cookie')).toContain('session=abc')
    const next = await fetch(`${f.url}${inside.headers.get('location')}`, {
      headers: { cookie: 'session=abc' },
      redirect: 'manual',
    })
    expect(next.status).toBe(200)
    expect(await next.text()).toBe('next-ok')
    const blocked = await fetch(`${f.url}/im/external`)
    expect(blocked.status).toBe(403)
    expect(openExternal).toHaveBeenCalledWith(externalUrl)
    expect(externalHits).toBe(0)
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
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      try {
        const port = (server.address() as AddressInfo).port
        const response = await fetch(`http://127.0.0.1:${port}/im/`)
        expect(response.status).toBe(phase === 'ready' ? 502 : 503)
      } finally {
        proxy.close()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
  })

  it('WS upgrade 只代理固定前缀，并转发 Cookie 与查询参数', async () => {
    let upgradeUrl = ''
    let upgradeCookie = ''
    const outside = vi.fn()
    const upstream = createServer((_req, res) => {
      res.writeHead(426)
      res.end('upgrade required')
    })
    const upstreamWss = new WebSocketServer({ noServer: true })
    upstream.on('upgrade', (req, socket, head) => {
      upgradeUrl = req.url ?? ''
      upgradeCookie = String(req.headers.cookie ?? '')
      upstreamWss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('message', (data) => ws.send(data))
      })
    })
    cleanups.push(() => {
      for (const client of upstreamWss.clients) client.terminate()
      upstreamWss.close()
      return Promise.resolve()
    })
    // 带 upgrade 的上游。
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())))
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/?token=ws-secret`
    const proxy = createDshImProxy({ getHost: () => fakeHost(upstreamUrl) })
    const server = createServer()
    server.on('upgrade', (req, socket, head) => {
      void proxy.handleUpgrade(req, socket as Duplex, head).then((handled) => {
        if (!handled) {
          outside()
          socket.destroy()
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(async () => {
      proxy.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
    const port = (server.address() as AddressInfo).port
    const ws = new WebSocket(`ws://127.0.0.1:${port}/im/socket?room=1`, {
      headers: { cookie: 'session=abc' },
    })
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve)
        ws.once('error', reject)
      })
      expect(upgradeUrl).toBe('/socket?room=1')
      expect(upgradeCookie).toBe('session=abc')
      const echo = new Promise<string>((resolve) => ws.once('message', (data) => resolve(String(data))))
      ws.send('ping')
      expect(await echo).toBe('ping')
      const blocked = new WebSocket(`ws://127.0.0.1:${port}/outside`, {
        headers: { cookie: 'session=abc' },
      })
      await new Promise<void>((resolve, reject) => {
        blocked.once('open', () => reject(new Error('outside upgrade must fail')))
        blocked.once('error', resolve)
      })
      expect(outside).toHaveBeenCalledTimes(1)
      expect(upgradeUrl).toBe('/socket?room=1')
    } finally {
      ws.terminate()
    }
  })
})

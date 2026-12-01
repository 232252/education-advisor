import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (_channel: string, event: { principal?: string }) => event.principal),
}))

vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('electron', async () => {
  const { fileTmpDir } = await import('./helpers/temp-dir')
  return { app: { getPath: () => fileTmpDir() } }
})
vi.mock('../../src/main/ipc/handle', () => ({
  hasInvokeHandler: () => true,
  invokeRegisteredHandler: mocks.invoke,
  dispatchSendHandler: vi.fn(),
  createWebInvokeEvent: (_send: unknown, meta: { principal: string }) => meta,
}))
vi.mock('../../src/main/ipc/broadcast', () => ({ addWebUiFanoutListener: () => () => {} }))

import { InternalHostService } from '../../src/main/services/internal-host-service'
import { tempDirAsync } from './helpers/temp-dir'

let root: string
let service: InternalHostService

beforeEach(async () => {
  root = await tempDirAsync('ea-internal-host-')
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'index.html'), '<!doctype html><title>internal</title>')
  service = new InternalHostService({ rendererRoot: root, uploadsDir: path.join(root, 'uploads') })
})

afterEach(async () => {
  await service.stop()
})

function tokenOf(url: string): string {
  return new URL(url).searchParams.get('k') || ''
}

async function bootstrapCookie(port: number, token: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/bootstrap?k=${token}`, {
    redirect: 'manual',
  })
  expect(response.status).toBe(303)
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

async function principalFor(port: number, cookie: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { cookie },
      origin: `http://127.0.0.1:${port}`,
      handshakeTimeout: 3000,
    })
    ws.on('open', () => ws.send(JSON.stringify({ type: 'invoke', id: '1', channel: 'settings:get', args: [] })))
    ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw)) as { type?: string; data?: string; message?: string }
      if (frame.type === 'hello' || frame.type === 'snapshot') return
      ws.close()
      if (frame.type === 'error') reject(new Error(frame.message || 'WS invoke failed'))
      else resolve(frame.data as string)
    })
    ws.on('error', reject)
  })
}

describe('internal host', () => {
  it('每次启动独立随机端口与 token', async () => {
    const other = new InternalHostService({ rendererRoot: root, uploadsDir: path.join(root, 'other') })
    try {
      const first = await service.start()
      const second = await other.start()
      expect(first.port).toBeGreaterThan(0)
      expect(second.port).toBeGreaterThan(0)
      expect(first.port).not.toBe(second.port)
      const firstToken = tokenOf(service.entryUrl())
      const secondToken = tokenOf(other.entryUrl())
      expect(firstToken.length).toBeGreaterThanOrEqual(32)
      expect(firstToken).not.toBe(secondToken)
    } finally {
      await other.stop()
    }
  })

  it('bootstrap 一次性 token 换内部 Cookie 并 303 到干净首页', async () => {
    const { port } = await service.start()
    const token = tokenOf(service.entryUrl())
    const cookie = await bootstrapCookie(port, token)
    expect(cookie).toContain('ea_internal_k=')
    expect(cookie).not.toContain('ea_k=')
    const page = await fetch(`http://127.0.0.1:${port}/index.html`, { headers: { cookie } })
    expect(page.status).toBe(200)
    const replay = await fetch(`http://127.0.0.1:${port}/bootstrap?k=${token}`, { redirect: 'manual' })
    expect(replay.status).toBe(403)
    const queryOnly = await fetch(`http://127.0.0.1:${port}/index.html?k=${token}`)
    expect(queryOnly.status).toBe(401)
  })

  it('同源 WS 凭内部 Cookie 获得 host principal', async () => {
    const { port } = await service.start()
    const cookie = await bootstrapCookie(port, tokenOf(service.entryUrl()))
    expect(await principalFor(port, cookie)).toBe('host')
  })

  it('无凭据拒绝 HTTP 与 WS', async () => {
    const { port } = await service.start()
    expect((await fetch(`http://127.0.0.1:${port}/index.html`)).status).toBe(401)
    await expect(principalFor(port, '')).rejects.toBeDefined()
  })

  it('关闭竞态: stop 先于启动落定会关闭刚取得的端口,start 明确失败', async () => {
    const starting = service.start()
    const stopping = service.stop()
    await expect(starting).rejects.toThrow('shutting down')
    await stopping
    expect(() => service.entryUrl()).toThrow('unavailable')
    await expect(service.start()).rejects.toThrow('shutting down')
  })
})

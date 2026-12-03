import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WebSocket } from 'ws'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { fanoutWebUi } from '../../src/main/ipc/broadcast'
import { handleIpc, registerSendHandler } from '../../src/main/ipc/handle'
import { startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-access-${Date.now()}`)
const token = 'access-test-token'
const ownerToken = 'access-owner-token'
let gw: Awaited<ReturnType<typeof startWebUiGateway>>

type Frame = {
  id?: string
  type: string
  channel?: string
  data?: unknown
  clientId?: string
  message?: string
  code?: string
  capability?: string
  recoverAction?: string
}
class Client {
  ws: WebSocket
  frames: Frame[] = []
  private pending: Array<() => void> = []
  constructor(port: number, query = '', headers: Record<string, string> = {}, accessToken = token) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?k=${accessToken}${query}`, { headers })
    this.ws.on('message', (raw) => {
      this.frames.push(JSON.parse(String(raw)) as Frame)
      for (const resolve of this.pending.splice(0)) resolve()
    })
  }
  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', resolve)
      this.ws.once('error', reject)
    })
    // open 只代表 TCP/WS 建立；等待控制帧落定后再让测试记录业务帧基线。
    await this.waitFor((frame) => frame.type === 'hello')
    await this.waitFor((frame) => frame.type === 'snapshot')
  }
  get clientId(): string {
    return this.frames.find((f) => f.clientId)?.clientId || ''
  }
  invoke(channel: string, args: unknown[] = []): Promise<Frame> {
    const id = `r-${this.frames.length}-${Date.now()}`
    this.ws.send(JSON.stringify({ id, type: 'invoke', channel, args }))
    return this.waitFor((f) => f.id === id)
  }
  send(channel: string, args: unknown[] = []): void {
    this.ws.send(JSON.stringify({ type: 'send', channel, args }))
  }
  subscribe(channel: string, scope: Record<string, string> = {}): void {
    this.ws.send(JSON.stringify({ type: 'subscribe', channel, ...scope }))
  }
  async waitFor(predicate: (frame: Frame) => boolean, after = 0): Promise<Frame> {
    const check = () => this.frames.slice(after).find(predicate)
    return new Promise<Frame>((resolve, reject) => {
      const found = check()
      if (found) return resolve(found)
      const timer = setTimeout(() => {
        this.ws.off('message', onChange)
        reject(new Error(`timed out; frames=${JSON.stringify(this.frames.slice(after))}`))
      }, 1500)
      const onChange = () => {
        const next = check()
        if (!next) return
        clearTimeout(timer)
        this.ws.off('message', onChange)
        resolve(next)
      }
      this.ws.on('message', onChange)
    })
  }
  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve()
    return new Promise((resolve) => {
      this.ws.once('close', () => resolve())
      this.ws.close()
    })
  }
}

const readHandler = vi.fn(async () => ({ rows: [] }))
const writeHandler = vi.fn(async () => ({ success: true }))
const hostHandler = vi.fn(async () => ({ accessToken: 'must-not-leak' }))
const restartHandler = vi.fn(async () => ({ success: true }))
const sendHandler = vi.fn()

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
  handleIpc('agent:list', readHandler)
  handleIpc('profile:set', writeHandler)
  handleIpc('sys:webui-status', hostHandler)
  handleIpc('sys:restart-app', restartHandler)
  handleIpc('sys:open-dialog', hostHandler)
  handleIpc('agent:run-manual', writeHandler)
  registerSendHandler('log:write-renderer', sendHandler)
  registerSendHandler('teacher-confirm:respond', sendHandler)
  registerSendHandler('agent-question:respond', sendHandler)
  gw = await startWebUiGateway({
    port: 0,
    token,
    ownerToken,
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
    // 模拟后续内部宿主装配的可信入口；浏览器查询串无法自选 admin。
    principalForRequest: (req) => (req.headers['x-internal-host'] === 'yes' ? 'admin' : undefined),
    surfaceForRequest: (_req, principal) => (principal === 'admin' ? 'internal-host' : 'remote-web'),
  })
})

afterAll(async () => {
  await gw?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('WebUI gateway principal authorization', () => {
  it('默认 teacher 可读/可业务写，宿主与原生通道在 handler 前拒绝', async () => {
    const client = new Client(gw.port)
    await client.open()
    try {
      expect((await client.invoke('agent:list')).type).toBe('result')
      expect((await client.invoke('profile:set', [{ nickname: 'x' }])).type).toBe('result')
      const beforeHost = hostHandler.mock.calls.length
      expect(await client.invoke('sys:webui-status')).toMatchObject({ type: 'error' })
      expect(await client.invoke('sys:open-dialog')).toMatchObject({ type: 'error' })
      expect(await client.invoke('future:unclassified')).toMatchObject({ type: 'error' })
      expect(hostHandler).toHaveBeenCalledTimes(beforeHost)
      client.send('log:write-renderer', ['remote log'])
      expect(await client.waitFor((f) => f.type === 'error')).toMatchObject({ type: 'error' })
      expect(sendHandler).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })

  it('按 undefinedArgs 元数据恢复顶层 undefined 可选参数', async () => {
    const client = new Client(gw.port)
    await client.open()
    try {
      const id = 'undefined-args'
      client.ws.send(
        JSON.stringify({
          id,
          type: 'invoke',
          channel: 'agent:list',
          args: [null, 'kept'],
          undefinedArgs: [0],
        }),
      )
      expect(await client.waitFor((frame) => frame.id === id)).toMatchObject({ type: 'result' })
      expect(readHandler.mock.calls.at(-1)?.slice(1)).toEqual([undefined, 'kept'])
    } finally {
      await client.close()
    }
  })

  it('畸形 undefinedArgs 在授权和执行 handler 前返回 INVALID_REQUEST', async () => {
    const client = new Client(gw.port)
    await client.open()
    try {
      const before = readHandler.mock.calls.length
      const cases: Array<{ args: unknown[]; undefinedArgs: unknown }> = [
        { args: [null], undefinedArgs: {} },
        { args: [null], undefinedArgs: [0, 0] },
        { args: [null], undefinedArgs: [-1] },
        { args: [null], undefinedArgs: [1] },
        { args: [null], undefinedArgs: [1.5] },
        { args: [null], undefinedArgs: ['0'] },
        { args: [null], undefinedArgs: Array.from({ length: 1025 }, (_, index) => index) },
        { args: ['keep'], undefinedArgs: [0] },
      ]
      for (const [index, testCase] of cases.entries()) {
        const id = `invalid-undefined-args-${index}`
        client.ws.send(
          JSON.stringify({
            id,
            type: 'invoke',
            channel: 'agent:list',
            ...testCase,
          }),
        )
        expect(await client.waitFor((frame) => frame.id === id)).toMatchObject({
          type: 'error',
          message: 'invalid request',
          code: 'INVALID_REQUEST',
          capability: 'transport',
          recoverAction: 'retry',
        })
      }
      expect(readHandler).toHaveBeenCalledTimes(before)
    } finally {
      await client.close()
    }
  })

  it('readonly 只读；浏览器不能通过 principal=admin 提权', async () => {
    const client = new Client(gw.port, '&principal=readonly')
    await client.open()
    try {
      expect((await client.invoke('agent:list')).type).toBe('result')
      const beforeWrite = writeHandler.mock.calls.length
      expect(await client.invoke('profile:set')).toMatchObject({ type: 'error' })
      expect(writeHandler).toHaveBeenCalledTimes(beforeWrite)
      const upload = await fetch(`http://127.0.0.1:${gw.port}/upload?k=${token}&principal=readonly`, {
        method: 'POST',
        headers: { 'Content-Length': '3', 'X-Filename': 'a.txt' },
        body: 'abc',
      })
      expect(upload.status).toBe(403)
      await upload.text()
    } finally {
      await client.close()
    }
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws?k=${token}&principal=admin`)
      ws.once('open', () => {
        ws.terminate()
        reject(new Error('remote admin upgrade must not open'))
      })
      ws.once('unexpected-response', (_req, res) => {
        expect(res.statusCode).toBe(403)
        res.resume()
        ws.terminate()
        resolve()
      })
      ws.once('error', reject)
    })
  })

  it('跨站 Fetch Metadata 请求在 WS 升级前被拒绝', async () => {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws?k=${token}`, {
        headers: { 'sec-fetch-site': 'cross-site' },
      })
      ws.once('open', () => {
        ws.terminate()
        reject(new Error('cross-site websocket must not open'))
      })
      ws.once('unexpected-response', (_req, res) => {
        expect(res.statusCode).toBe(403)
        res.resume()
        ws.terminate()
        resolve()
      })
      ws.once('error', reject)
    })
  })

  it('web-admin 可管理业务但不能调用原生设备', async () => {
    const client = new Client(gw.port, '', {}, ownerToken)
    await client.open()
    try {
      expect((await client.invoke('sys:webui-status')).type).toBe('result')
      expect((await client.invoke('profile:set')).type).toBe('result')
      // 网关从实际 TCP 连接推导 loopback，并覆盖请求中的同名伪参数。
      expect((await client.invoke('sys:restart-app', [{ loopback: false }])).type).toBe('result')
      expect(restartHandler.mock.calls.at(-1)?.[0]).toMatchObject({
        principal: 'web-admin',
        surface: 'remote-web',
        loopback: true,
      })
      expect(await client.invoke('sys:open-dialog')).toMatchObject({
        type: 'error',
        code: 'NATIVE_CAPABILITY_DENIED',
      })
    } finally {
      await client.close()
    }
  })

  it('仅内部宿主解析器可授予 admin，且仍不能访问未分类通道', async () => {
    const client = new Client(gw.port, '', { 'x-internal-host': 'yes' })
    await client.open()
    try {
      expect((await client.invoke('sys:webui-status')).type).toBe('result')
      expect((await client.invoke('sys:open-dialog')).type).toBe('result')
      expect((await client.invoke('profile:set')).type).toBe('result')
      expect(await client.invoke('future:unclassified')).toMatchObject({ type: 'error' })
    } finally {
      await client.close()
    }
  })

  it('事件按 principal 过滤，普通事件保持原帧形状', async () => {
    const teacher = new Client(gw.port)
    const readonly = new Client(gw.port, '&principal=readonly')
    const admin = new Client(gw.port, '', { 'x-internal-host': 'yes' })
    await Promise.all([teacher.open(), readonly.open(), admin.open()])
    try {
      teacher.subscribe('agent:status-update')
      teacher.subscribe('grading:progress')
      readonly.subscribe('agent:status-update')
      admin.subscribe('agent:status-update')
      admin.subscribe('grading:progress')
      admin.subscribe('sys:update-progress')
      admin.subscribe('dsh-im:progress')
      await new Promise((resolve) => setTimeout(resolve, 20))
      const starts = [teacher.frames.length, readonly.frames.length, admin.frames.length]
      fanoutWebUi('agent:status-update', { state: 'idle' })
      fanoutWebUi('grading:progress', { done: 1 })
      fanoutWebUi('sys:update-progress', { percent: 50 })
      fanoutWebUi('dsh-im:progress', { step: 'boot' })
      fanoutWebUi('future:unclassified', { secret: true })
      await teacher.waitFor((f) => f.channel === 'grading:progress', starts[0])
      await admin.waitFor((f) => f.channel === 'dsh-im:progress', starts[2])
      await new Promise((r) => setTimeout(r, 100))
      expect(teacher.frames.slice(starts[0]).map((f) => f.channel)).toEqual([
        'agent:status-update',
        'grading:progress',
      ])
      expect(readonly.frames.slice(starts[1]).map((f) => f.channel)).toEqual(['agent:status-update'])
      expect(admin.frames.slice(starts[2]).map((f) => f.channel)).toEqual([
        'agent:status-update',
        'grading:progress',
        'sys:update-progress',
        'dsh-im:progress',
      ])
      expect(teacher.frames.find((f) => f.type === 'event' && f.channel === 'agent:status-update')).toEqual({
        type: 'event',
        channel: 'agent:status-update',
        data: { state: 'idle' },
      })
    } finally {
      await teacher.close()
      await readonly.close()
      await admin.close()
    }
  })

  it('scoped event 只发给发起运行的连接', async () => {
    const first = new Client(gw.port)
    const second = new Client(gw.port)
    await Promise.all([first.open(), second.open()])
    try {
      first.subscribe('agent:status-update')
      second.subscribe('agent:status-update')
      await first.waitFor((f) => f.type === 'subscribed')
      await second.waitFor((f) => f.type === 'subscribed')
      await first.invoke('agent:run-manual', ['a1', { agentId: 'agent-1' }])
      const secondAt = second.frames.length
      fanoutWebUi('agent:status-update', { agentId: 'agent-1', status: 'running' })
      await first.waitFor((f) => f.type === 'event' && f.channel === 'agent:status-update')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(second.frames.slice(secondAt)).toEqual([])
    } finally {
      await first.close()
      await second.close()
    }
  })

  it('确认/提问按目标 clientId 定向，其他连接不能应答', async () => {
    const owner = new Client(gw.port)
    await owner.open()
    owner.subscribe('teacher-confirm:request')
    owner.subscribe('agent-question:request', { sessionId: 's1' })
    await owner.waitFor((f) => f.type === 'subscribed' && f.channel === 'teacher-confirm:request')
    await owner.waitFor((f) => f.type === 'subscribed' && f.channel === 'agent-question:request')
    // 单连接时可由现有 requestId 形状确定归属，并仅在定向事件帧上暴露 clientId。
    fanoutWebUi('teacher-confirm:request', { id: 'bootstrap-confirm', kind: 'delete-exam' })
    await owner.waitFor((f) => f.channel === 'teacher-confirm:request')
    expect(owner.clientId).not.toBe('')
    const other = new Client(gw.port)
    const readonly = new Client(gw.port, '&principal=readonly')
    await Promise.all([other.open(), readonly.open()])
    try {
      const confirmId = 'confirm-directed'
      const payload = { id: confirmId, kind: 'delete-exam', detail: 'midterm' }
      const starts = [owner.frames.length, other.frames.length, readonly.frames.length]
      fanoutWebUi('teacher-confirm:request', { ...payload, clientId: owner.clientId })
      const delivered = await owner.waitFor((f) => f.channel === 'teacher-confirm:request', starts[0])
      expect(delivered.data).toEqual({ ...payload, clientId: owner.clientId })
      expect(delivered.clientId).toBe(owner.clientId)
      await new Promise((r) => setTimeout(r, 100))
      expect(other.frames.slice(starts[1])).toEqual([])
      expect(readonly.frames.slice(starts[2])).toEqual([])

      const before = sendHandler.mock.calls.length
      other.send('teacher-confirm:respond', [confirmId, true])
      expect(await other.waitFor((f) => f.type === 'error', starts[1])).toMatchObject({ type: 'error' })
      readonly.send('teacher-confirm:respond', [confirmId, true])
      expect(await readonly.waitFor((f) => f.type === 'error', starts[2])).toMatchObject({ type: 'error' })
      expect(sendHandler).toHaveBeenCalledTimes(before)

      owner.send('teacher-confirm:respond', [confirmId, true])
      await new Promise((r) => setTimeout(r, 100))
      expect(sendHandler).toHaveBeenCalledTimes(before + 1)
      // 已消费的请求不能重复应答。
      const retryAt = owner.frames.length
      owner.send('teacher-confirm:respond', [confirmId, true])
      expect(await owner.waitFor((f) => f.type === 'error', retryAt)).toMatchObject({ type: 'error' })
      expect(sendHandler).toHaveBeenCalledTimes(before + 1)

      const questionAt = owner.frames.length
      fanoutWebUi('agent-question:request', {
        requestId: 'question-directed',
        sessionId: 's1',
        questions: [],
        clientId: owner.clientId,
      })
      expect(await owner.waitFor((f) => f.channel === 'agent-question:request', questionAt)).toMatchObject({
        clientId: owner.clientId,
      })
      const otherAt = other.frames.length
      other.send('agent-question:respond', [{ requestId: 'question-directed', cancelled: true }])
      expect(await other.waitFor((f) => f.type === 'error', otherAt)).toMatchObject({ type: 'error' })
      owner.send('agent-question:respond', [{ requestId: 'question-directed', cancelled: true }])
      await new Promise((r) => setTimeout(r, 100))
      expect(sendHandler).toHaveBeenCalledTimes(before + 2)
    } finally {
      await owner.close()
      await other.close()
      await readonly.close()
    }
  })

  it('无法唯一识别发起者的交互请求不跨客户端广播', async () => {
    const first = new Client(gw.port)
    const second = new Client(gw.port)
    await Promise.all([first.open(), second.open()])
    try {
      const starts = [first.frames.length, second.frames.length]
      fanoutWebUi('agent-question:request', {
        requestId: 'ambiguous-question',
        sessionId: 's1',
        questions: [],
      })
      await new Promise((r) => setTimeout(r, 100))
      expect(first.frames.slice(starts[0])).toEqual([])
      expect(second.frames.slice(starts[1])).toEqual([])
    } finally {
      await first.close()
      await second.close()
    }
  })
})

import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { X509Certificate } from 'node:crypto'
import fsp from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { WebSocket } from 'ws'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({ extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } } }),
)

import { addWebUiFanoutListener, fanoutWebUi, sendToRenderer } from '../../src/main/ipc/broadcast'
import { handleIpc, invokeRegisteredHandler, createWebInvokeEvent } from '../../src/main/ipc/handle'
import { originAllowed, startWebUiGateway } from '../../src/main/services/webui/gateway'
import { ensureWebUiTls, loadTlsFromFiles, type TlsMaterial } from '../../src/main/services/webui/tls'
import type { GatewayOptions } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-tls-${Date.now()}`)

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

function startGw(tls: TlsMaterial, extra: Partial<GatewayOptions> = {}) {
  return startWebUiGateway({
    port: 0,
    token: 'secret-token',
    protocol: 'https',
    bind: 'lan',
    ipv6: true,
    tls,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
    ...extra,
  })
}

describe('webui tls / gateway', () => {
  it('ensureWebUiTls 写出可解析的自签证书', async () => {
    const tls = await ensureWebUiTls(tmpDir)
    expect(tls.cert).toContain('BEGIN CERTIFICATE')
    expect(tls.key).toContain('BEGIN')
    expect(tls.fingerprintSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(new X509Certificate(tls.cert).fingerprint256.replace(/:/g, '').toLowerCase()).toBe(
      tls.fingerprintSha256,
    )
    const x509 = new X509Certificate(tls.cert)
    expect(x509.checkHost('localhost')).toBe('localhost')
    expect(x509.checkIP('127.0.0.1')).toBeTruthy()
    expect(x509.checkIP('::1')).toBeTruthy()
    const loaded = loadTlsFromFiles(`${tmpDir}/key.pem`, `${tmpDir}/cert.pem`)
    expect(loaded?.fingerprintSha256).toBe(tls.fingerprintSha256)
    expect(loadTlsFromFiles('', '')).toBeNull()
  })

  it('loadTlsFromFiles 接受 PKCS#1 PEM 与 DER 证书/私钥', async () => {
    const tls = await ensureWebUiTls(tmpDir)
    const pkcs1 = path.join(tmpDir, 'key.pkcs1.pem')
    const derKey = path.join(tmpDir, 'key.der')
    const derCert = path.join(tmpDir, 'cert.der')
    const { createPrivateKey } = await import('node:crypto')
    const pkcs1Pem = createPrivateKey(tls.key).export({ type: 'pkcs1', format: 'pem' }).toString()
    const pkcs8Der = createPrivateKey(tls.key).export({ type: 'pkcs8', format: 'der' }) as Buffer
    await fsp.writeFile(pkcs1, pkcs1Pem)
    await fsp.writeFile(derKey, pkcs8Der)
    await fsp.writeFile(derCert, new X509Certificate(tls.cert).raw)
    expect(loadTlsFromFiles(pkcs1, `${tmpDir}/cert.pem`)?.fingerprintSha256).toBe(tls.fingerprintSha256)
    expect(loadTlsFromFiles(derKey, derCert)?.fingerprintSha256).toBe(tls.fingerprintSha256)
    const bundle = path.join(tmpDir, 'bundle.pem')
    await fsp.writeFile(bundle, `${tls.cert}\n${tls.key}`)
    expect(loadTlsFromFiles(bundle, bundle)?.fingerprintSha256).toBe(tls.fingerprintSha256)
  })

  it('sendToRenderer 只扇出到 Host WebUI，不再调用 webContents.send', () => {
    const send = vi.fn()
    const win = { isDestroyed: () => false, webContents: { send } } as never
    const seen: Array<[string, unknown]> = []
    const unsub = addWebUiFanoutListener((ch, payload) => seen.push([ch, payload]))
    sendToRenderer(win, 'agent:status-update', { ok: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(seen).toEqual([['agent:status-update', { ok: 1 }]])
    unsub()
    fanoutWebUi('x', 1)
    expect(seen).toHaveLength(1)
  })

  // #69 起(beta.24–29)的回归: 网关按范围键判归属, runId 从不登记 —— 在某条连接的调用里发出的对话状态事件
  // 被当成归属不明, 发起运行的连接收不到。补上发起连接的身份后网关按「点名」投递。
  describe('sendToRenderer 给范围事件补上发起连接', () => {
    /** 在一条连接的宿主调用里执行(经 handleIpc 的包装, 与网关调用同一条路) */
    async function inHostCall(clientId: string | undefined, fn: () => unknown): Promise<void> {
      handleIpc('test:host-call', async () => fn())
      await invokeRegisteredHandler('test:host-call', {
        webUi: true,
        principal: 'teacher',
        surface: 'internal-host',
        clientId,
      }, [])
    }

    it('带范围键的事件在谁的调用里发出就带上谁的连接身份; 不在调用里、或调用里没有连接身份的, 原样', async () => {
      const seen: Array<[string, unknown]> = []
      const unsub = addWebUiFanoutListener((ch, payload) => seen.push([ch, payload]))
      const plain = { taskId: 't1', done: 1 }
      const inCall = { taskId: 't1', done: 2 }
      try {
        sendToRenderer(undefined, 'grading:progress', plain)
        await inHostCall('conn-1', () => sendToRenderer(undefined, 'grading:progress', inCall))
        // 调用里等了一步再发出(异步收尾)也补得上
        await inHostCall('conn-1', () =>
          Promise.resolve().then(() => sendToRenderer(undefined, 'grading:completed', { taskId: 't1' })),
        )
        // 不带范围键的全局事件: 在调用里发出也不补, 照旧发给所有订阅了的连接
        await inHostCall('conn-1', () =>
          sendToRenderer(undefined, 'sys:update-progress', { percent: 50 }),
        )
        // 自己已经带了连接身份的不覆盖
        await inHostCall('conn-1', () =>
          sendToRenderer(undefined, 'teacher-confirm:request', {
            id: 'c1',
            sessionId: 's1',
            clientId: 'conn-2',
          }),
        )
        await inHostCall(undefined, () =>
          sendToRenderer(undefined, 'grading:progress', { taskId: 't1', done: 3 }),
        )
      } finally {
        unsub()
      }
      expect(seen).toEqual([
        ['grading:progress', { taskId: 't1', done: 1 }],
        ['grading:progress', { taskId: 't1', done: 2, clientId: 'conn-1' }],
        ['grading:completed', { taskId: 't1', clientId: 'conn-1' }],
        ['sys:update-progress', { percent: 50 }],
        ['teacher-confirm:request', { id: 'c1', sessionId: 's1', clientId: 'conn-2' }],
        ['grading:progress', { taskId: 't1', done: 3 }],
      ])
      // 补身份是另抄一份, 不改调用方手里的事件对象
      expect(plain).toEqual({ taskId: 't1', done: 1 })
      expect(inCall).toEqual({ taskId: 't1', done: 2 })
    })

    it('sessionId / runId / agentId 开头的事件同样补; 不是对象的事件原样', async () => {
      const seen: Array<[string, unknown]> = []
      const unsub = addWebUiFanoutListener((ch, payload) => seen.push([ch, payload]))
      try {
        await inHostCall('conn-1', () => sendToRenderer(undefined, 'ai:chat-stream', { sessionId: 's1', delta: '你' }))
        await inHostCall('conn-1', () => sendToRenderer(undefined, 'x:run', { runId: 'r1' }))
        await inHostCall('conn-1', () => sendToRenderer(undefined, 'x:agent', { agentId: 'main' }))
        await inHostCall('conn-1', () => sendToRenderer(undefined, 'dsh-im:closed', undefined))
        await inHostCall('conn-1', () => sendToRenderer(undefined, 'x:text', 'done'))
      } finally {
        unsub()
      }
      expect(seen).toEqual([
        ['ai:chat-stream', { sessionId: 's1', delta: '你', clientId: 'conn-1' }],
        ['x:run', { runId: 'r1', clientId: 'conn-1' }],
        ['x:agent', { agentId: 'main', clientId: 'conn-1' }],
        ['dsh-im:closed', undefined],
        ['x:text', 'done'],
      ])
    })
  })

  it('HTTPS 网关：无令牌 GET 401，有令牌 WSS 可调用', async () => {
    const tls = await ensureWebUiTls(tmpDir)
    handleIpc('agent:list', async () => ({ pong: true }))
    const gw = await startGw(tls)
    expect(gw.port).toBeGreaterThan(0)

    await new Promise<void>((resolve, reject) => {
      const req = https.request(
        {
          hostname: '127.0.0.1',
          port: gw.port,
          path: '/',
          method: 'GET',
          rejectUnauthorized: false,
        },
        (res) => {
          try {
            expect(res.statusCode).toBe(401)
            res.resume()
            resolve()
          } catch (err) {
            reject(err)
          }
        },
      )
      req.on('error', reject)
      req.end()
    })

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${gw.port}/ws`, {
        rejectUnauthorized: false,
      })
      ws.on('open', () => {
        ws.close()
        reject(new Error('should not open without token'))
      })
      ws.on('error', () => resolve())
      ws.on('unexpected-response', () => {
        ws.terminate()
        resolve()
      })
    })

    const event = createWebInvokeEvent(() => {})
    const result = await invokeRegisteredHandler('agent:list', event, [])
    expect(result).toEqual({ pong: true })

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`wss://127.0.0.1:${gw.port}/ws?k=secret-token`, {
        rejectUnauthorized: false,
      })
      ws.on('open', () => {
        ws.send(JSON.stringify({ id: '1', type: 'invoke', channel: 'agent:list', args: [] }))
      })
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; data?: { pong?: boolean } }
        if (msg.type === 'hello' || msg.type === 'snapshot') return
        try {
          expect(msg.type).toBe('result')
          expect(msg.data).toEqual({ pong: true })
          ws.close()
          resolve()
        } catch (err) {
          reject(err)
        }
      })
      ws.on('error', reject)
    })

    await gw.close()
  })

  it('明文 HTTP 不能连上 HTTPS 网关；带令牌的 HTTPS GET 可以', async () => {
    const tls = await ensureWebUiTls(tmpDir)
    const gw = await startGw(tls, { token: 't' })
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: gw.port,
          path: '/',
          method: 'GET',
        },
        () => {
          reject(new Error('plaintext HTTP must not receive a response from HTTPS gateway'))
        },
      )
      req.on('error', () => resolve())
      req.setTimeout(2000, () => {
        req.destroy()
        resolve()
      })
      req.end()
    })
    await new Promise<void>((resolve, reject) => {
      const req = https.request(
        {
          hostname: '127.0.0.1',
          port: gw.port,
          path: '/?k=t',
          method: 'GET',
          rejectUnauthorized: false,
        },
        (res) => {
          expect(res.statusCode).toBeGreaterThanOrEqual(200)
          expect(res.statusCode).toBeLessThan(400)
          const setCookie = res.headers['set-cookie']?.join(';') || ''
          expect(setCookie).toContain('ea_k=')
          expect(res.headers['x-content-type-options']).toBe('nosniff')
          res.resume()
          resolve()
        },
      )
      req.on('error', reject)
      req.end()
    })
    await gw.close()
  })

  it('originAllowed: 同源通过；Host 不一致拒绝；HTTP Origin 在 HTTPS 下拒绝', () => {
    expect(
      originAllowed(
        { headers: { origin: 'https://127.0.0.1:18765', host: '127.0.0.1:18765' } },
        'https',
      ),
    ).toBe(true)
    expect(
      originAllowed(
        { headers: { origin: 'https://webui.example.com', host: '127.0.0.1:18766' } },
        'https',
      ),
    ).toBe(false)
    expect(
      originAllowed(
        { headers: { origin: 'http://127.0.0.1:18766', host: '127.0.0.1:18766' } },
        'https',
      ),
    ).toBe(false)
    expect(
      originAllowed(
        { headers: { origin: 'http://127.0.0.1:18766', host: '127.0.0.1:18766' } },
        'http',
      ),
    ).toBe(true)
  })

  it('HTTP 协议网关可用令牌访问', async () => {
    const tls = await ensureWebUiTls(tmpDir)
    handleIpc('agent:list', async () => ({ pong: true }))
    const gw = await startGw(tls, { protocol: 'http', token: 'http-token', ipv6: false, bind: 'loopback' })
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: gw.port,
          path: '/?k=http-token',
          method: 'GET',
        },
        (res) => {
          expect(res.statusCode).toBeGreaterThanOrEqual(200)
          expect(res.statusCode).toBeLessThan(400)
          res.resume()
          resolve()
        },
      )
      req.on('error', reject)
      req.end()
    })
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws?k=http-token`)
      ws.on('open', () => {
        ws.send(JSON.stringify({ id: '1', type: 'invoke', channel: 'agent:list', args: [] }))
      })
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string; data?: { pong?: boolean } }
        if (msg.type === 'hello' || msg.type === 'snapshot') return
        try {
          expect(msg.type).toBe('result')
          expect(msg.data).toEqual({ pong: true })
          ws.close()
          resolve()
        } catch (err) {
          reject(err)
        }
      })
      ws.on('error', reject)
    })
    await gw.close()
  })

  it('POST /upload 把浏览器文件落到主机目录；无令牌 401；GET 405', async () => {
    const tls = await ensureWebUiTls(tmpDir)
    const gw = await startGw(tls, {
      protocol: 'http',
      token: 'up-token',
      ipv6: false,
      bind: 'loopback',
    })
    const uploadsDir = path.join(tmpDir, 'uploads')

    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: gw.port,
          path: '/upload',
          method: 'POST',
          headers: { 'Content-Length': '3', 'X-Filename': 'a.txt' },
        },
        (res) => {
          try {
            expect(res.statusCode).toBe(401)
            res.resume()
            resolve()
          } catch (err) {
            reject(err)
          }
        },
      )
      req.on('error', reject)
      req.end('abc')
    })

    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: gw.port,
          path: '/upload?k=up-token',
          method: 'GET',
        },
        (res) => {
          try {
            expect(res.statusCode).toBe(405)
            res.resume()
            resolve()
          } catch (err) {
            reject(err)
          }
        },
      )
      req.on('error', reject)
      req.end()
    })

    const body = Buffer.from('roster-bytes')
    const saved = await new Promise<{ status: number; json: { success: boolean; fileId: string; name: string } }>(
      (resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: gw.port,
            path: '/upload',
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': body.length,
              'X-Filename': encodeURIComponent('花名册.xlsx'),
              'X-EA-Token': 'up-token',
            },
          },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (c) => chunks.push(c as Buffer))
            res.on('end', () => {
              try {
                const json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                  success: boolean
                  fileId: string
                  name: string
                }
                resolve({ status: res.statusCode || 0, json })
              } catch (err) {
                reject(err)
              }
            })
          },
        )
        req.on('error', reject)
        req.end(body)
      },
    )
    expect(saved.status).toBe(200)
    expect(saved.json.success).toBe(true)
    expect(saved.json.name).toBe('花名册.xlsx')
    expect(saved.json.fileId).toMatch(/^f_/)
    const files = await fsp.readdir(uploadsDir)
    expect(files).toHaveLength(1)
    expect(await fsp.readFile(path.join(uploadsDir, files[0]))).toEqual(body)

    await gw.close()
  })
})

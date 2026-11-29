// =============================================================
// batch 252 — lan / all 模式绑 :: 失败时回落 0.0.0.0;IPv6 允许段按时间窗刷新
//
// 缺陷形态:绑定范围不是回环、且开了 IPv6(默认开)时只试 ::。机器禁用了 IPv6(学校统一管理的
// 电脑常见)时 listen 报 EADDRNOTAVAIL / EAFNOSUPPORT,网关直接判「启动失败」——其实 0.0.0.0 能用。
// 另一处:IPv6 允许段在网关启动时算一次就不变,教师换 Wi-Fi 之后界面列出的新地址网关自己不认。
//
// 本机没法真的关掉 IPv6:在 net.Server.prototype.listen 上做手脚,让「绑 ::」在下一个 tick 报错,
// 其余照真听——模拟的就是操作系统拒绝这个地址。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { afterEach, afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () =>
  (
    await import('./helpers/electron-mock')
  ).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-gw-v6-${Date.now()}`)
const TOKEN = 'secret-token'
let gateway: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
})

afterEach(async () => {
  await gateway?.close()
  gateway = null
  vi.restoreAllMocks()
})

afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

type ListenFn = (...args: unknown[]) => net.Server

/** 让「绑 host」在下一个 tick 以给定错误码失败,其余照真听 */
function refuseBindTo(host: string, code: string) {
  const real = net.Server.prototype.listen as ListenFn
  return vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (
    this: net.Server,
    ...args: unknown[]
  ) {
    const first = args[0] as { host?: string } | undefined
    if (first && typeof first === 'object' && first.host === host) {
      process.nextTick(() =>
        this.emit('error', Object.assign(new Error(`listen ${host}: ${code}`), { code })),
      )
      return this
    }
    return real.apply(this, args)
  } as ListenFn)
}

function startLan(ipv6 = true): Promise<GatewayHandle> {
  return startWebUiGateway({
    port: 0,
    token: TOKEN,
    protocol: 'http',
    bind: 'lan',
    ipv6,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
  })
}

function get(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: `/?k=${TOKEN}`, method: 'GET' },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

describe('lan 模式绑 :: 失败时的回落', () => {
  it('机器没有 IPv6(EADDRNOTAVAIL)→ 回落 0.0.0.0,网关照常监听', async () => {
    refuseBindTo('::', 'EADDRNOTAVAIL')
    const gw = await startLan()
    gateway = gw
    expect(gw.port).toBeGreaterThan(0)
    expect(await get(gw.port)).toBe(200)
  })

  it('协议族不可用(EAFNOSUPPORT)同样回落', async () => {
    refuseBindTo('::', 'EAFNOSUPPORT')
    const gw = await startLan()
    gateway = gw
    expect(await get(gw.port)).toBe(200)
  })

  it('端口被占(EADDRINUSE)不回落:原样抛出,编排层要靠它换端口重试', async () => {
    refuseBindTo('::', 'EADDRINUSE')
    await expect(startLan()).rejects.toMatchObject({ code: 'EADDRINUSE' })
  })

  it('回环模式不走这条路:绑 127.0.0.1 不受 :: 被拒影响', async () => {
    refuseBindTo('::', 'EADDRNOTAVAIL')
    const gw = await startWebUiGateway({
      port: 0,
      token: TOKEN,
      protocol: 'http',
      bind: 'loopback',
      ipv6: false,
      rendererRoot: tmpDir,
      uploadsDir: path.join(tmpDir, 'uploads'),
    })
    gateway = gw
    expect(await get(gw.port)).toBe(200)
  })
})

describe('IPv6 允许段随网络变化刷新', () => {
  it('网关按时间窗重算允许段(源码接线:不再用启动时算好的那份)', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../src/main/services/webui/gateway.ts'),
      'utf8',
    )
    expect(src).toContain('const currentPrefixes = createPrefixCache(')
    expect(src).toContain('remoteAllowed(ip, opts.bind, currentPrefixes())')
    expect(src).not.toContain('const prefixes = localIpv6Prefix64s()')
  })
})

// =============================================================
// batch 251 — 网关鉴权:请求带来的几份凭据里有一份对就放行;失败计数按时间窗
//
// 缺陷形态:tokenFromRequest 只给第一份凭据(查询串 ?k= 优先)。教师「刷新令牌」之后,手机浏览器
// 记着新令牌的 Cookie,可桌面主屏幕的书签里还是旧链接(带旧 ?k=):从书签打开 → 拿旧 ?k= 去比 → 401,
// 还给这台设备记一次失败。失败计数以前只增不减,攒满 12 次就锁 30 秒,这期间连对的链接也 429。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'

vi.mock('electron', async () =>
  (
    await import('./helpers/electron-mock')
  ).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() }, protocol: { handle: vi.fn() } },
  }),
)

import { type GatewayHandle, startWebUiGateway } from '../../src/main/services/webui/gateway'

const tmpDir = path.join(fileTmpDir(), `webui-gw-cred-${Date.now()}`)
const TOKEN = 'secret-token'
const OWNER = 'owner-token'
const STALE = 'stale-token'
let gateway: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
})

afterAll(async () => {
  await gateway?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function startHttp(): Promise<GatewayHandle> {
  await gateway?.close()
  gateway = await startWebUiGateway({
    port: 0,
    token: TOKEN,
    ownerToken: OWNER,
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
  })
  return gateway
}

function get(
  port: number,
  pathName: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; setCookie: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: pathName, method: 'GET', headers },
      (res) => {
        res.resume()
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, setCookie: res.headers['set-cookie']?.join('; ') }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

describe('网关鉴权 — 几份凭据里有一份对就放行', () => {
  it('书签里过期的 ?k= + 浏览器记住的 Cookie → 200', async () => {
    const gw = await startHttp()
    const res = await get(gw.port, `/?k=${STALE}`, { Cookie: `ea_k=${TOKEN}` })
    expect(res.status).toBe(200)
    // 过期的 ?k= 不该拿去刷新 ea_k，但首次访问仍会签发 ea_cid。
    expect(res.setCookie ?? '').not.toContain('ea_k=')
  })

  it('过期的 ?k= + 对的 X-EA-Token 头 → 200;过期的 ?k= + 对的 Bearer → 200', async () => {
    const gw = await startHttp()
    expect(await get(gw.port, `/?k=${STALE}`, { 'X-EA-Token': TOKEN })).toMatchObject({ status: 200 })
    expect(await get(gw.port, `/?k=${STALE}`, { Authorization: `Bearer ${TOKEN}` })).toMatchObject({
      status: 200,
    })
  })

  it('对的 ?k= + 过期的 Cookie → 200 且用对的令牌刷新 Cookie', async () => {
    const gw = await startHttp()
    const res = await get(gw.port, `/?k=${TOKEN}`, { Cookie: `ea_k=${STALE}` })
    expect(res.status).toBe(200)
    expect(res.setCookie).toContain(`ea_k=${TOKEN}`)
  })

  it('owner token 可进入并刷新管理 Cookie', async () => {
    const gw = await startHttp()
    const res = await get(gw.port, `/?k=${OWNER}`, { Cookie: `ea_k=${STALE}` })
    expect(res.status).toBe(200)
    expect(res.setCookie).toContain(`ea_k=${OWNER}`)
  })

  it('过期的 ?k= 反复 30 次 + 有效 Cookie:始终 200,不会被锁', async () => {
    const gw = await startHttp()
    for (let i = 0; i < 30; i++) {
      expect(await get(gw.port, `/?k=${STALE}`, { Cookie: `ea_k=${TOKEN}` })).toMatchObject({
        status: 200,
      })
    }
  })

  it('几份凭据全不对才算失败:攒满 12 次后这台设备被锁,连对的 Cookie 也 429(锁的行为不变)', async () => {
    const gw = await startHttp()
    for (let i = 0; i < 12; i++) {
      expect(await get(gw.port, `/?k=${STALE}`, { Cookie: `ea_k=${STALE}` })).toMatchObject({
        status: 401,
      })
    }
    expect(await get(gw.port, '/', { Cookie: `ea_k=${TOKEN}` })).toMatchObject({ status: 429 })
  })
})

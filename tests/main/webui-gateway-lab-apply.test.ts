// =============================================================
// WebUI 网关 — 实验申请页在设备侧的两个固定路径
// 申请人经中继的一次性链接进来:中继校验申请码后把请求经设备隧道转到这里。
// 这里必须只认这两个路径、带桥接 token 才放行,并把校验结果如实回给申请页。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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

import { type GatewayHandle, type LabApplyRoutes, startWebUiGateway } from '../../src/main/services/webui/gateway'
import { LabApplicationError } from '../../src/main/services/lab/applications-service'

const tmpDir = path.join(fileTmpDir(), `webui-gw-lab-apply-${Date.now()}`)
const TOKEN = 'bridge-token'
let gateway: GatewayHandle | null = null

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>ok</title>')
})

afterEach(async () => {
  await gateway?.close()
  gateway = null
})

afterAll(async () => {
  await gateway?.close()
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

async function start(labApply?: LabApplyRoutes): Promise<number> {
  gateway = await startWebUiGateway({
    port: 0,
    token: TOKEN,
    protocol: 'http',
    bind: 'loopback',
    ipv6: false,
    rendererRoot: tmpDir,
    uploadsDir: path.join(tmpDir, 'uploads'),
    ...(labApply ? { labApply } : {}),
  })
  return gateway.port
}

function request(
  port: number,
  method: string,
  pathname: string,
  body?: Buffer,
  authenticated = true,
): Promise<{ status: number; type: string; text: string; json: unknown }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers: {
          ...(body ? { 'content-type': 'application/json', 'content-length': String(body.length) } : {}),
          ...(authenticated ? { authorization: `Bearer ${TOKEN}` } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: unknown = null
          try {
            json = JSON.parse(text)
          } catch {
            // 非 JSON 响应
          }
          resolve({
            status: res.statusCode ?? 0,
            type: String(res.headers['content-type'] ?? ''),
            text,
            json,
          })
        })
      },
    )
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

describe('gateway /lab-apply/*', () => {
  it('带桥接 token 才放行:目录与提交都到装配层,响应是不缓存的 JSON', async () => {
    const routes: LabApplyRoutes = {
      catalog: vi.fn(async () => [{ id: 'exp-1', name: '探究凸透镜成像', tag: '八年级物理' }]),
      submit: vi.fn(async (body: unknown) => ({ ok: true, id: 'apply-1', echo: body })),
    }
    const port = await start(routes)

    expect((await request(port, 'GET', '/lab-apply/catalog', undefined, false)).status).toBe(401)
    expect((await request(port, 'POST', '/lab-apply/submit', Buffer.from('{}'), false)).status).toBe(401)
    expect(routes.catalog).not.toHaveBeenCalled()
    expect(routes.submit).not.toHaveBeenCalled()

    const catalog = await request(port, 'GET', '/lab-apply/catalog')
    expect(catalog.status).toBe(200)
    expect(catalog.type).toContain('application/json')
    expect(catalog.json).toEqual({ experiments: [{ id: 'exp-1', name: '探究凸透镜成像', tag: '八年级物理' }] })

    const body = Buffer.from(JSON.stringify({ applicantName: '测试甲', experimentIds: ['exp-1'] }))
    const submitted = await request(port, 'POST', '/lab-apply/submit', body)
    expect(submitted.status).toBe(200)
    expect(routes.submit).toHaveBeenCalledWith({ applicantName: '测试甲', experimentIds: ['exp-1'] })
    expect(submitted.json).toMatchObject({ ok: true, id: 'apply-1' })
  })

  it('正文不是 JSON 回 400;超过 16 KiB 回 413 并关连接;方法不对回 405;别的路径一律 404', async () => {
    const routes: LabApplyRoutes = { catalog: vi.fn(), submit: vi.fn(async () => ({ ok: true })) }
    const port = await start(routes)

    const broken = await request(port, 'POST', '/lab-apply/submit', Buffer.from('{not json'))
    expect(broken.status).toBe(400)
    expect(broken.json).toMatchObject({ error: 'invalid_application' })

    const oversized = await request(
      port,
      'POST',
      '/lab-apply/submit',
      Buffer.from(JSON.stringify({ applicantName: '甲', notes: 'x'.repeat(20 * 1024) })),
    )
    expect(oversized.status).toBe(413)
    expect(routes.submit).toHaveBeenCalledTimes(0)

    expect((await request(port, 'POST', '/lab-apply/catalog')).status).toBe(405)
    expect((await request(port, 'GET', '/lab-apply/submit')).status).toBe(405)
    // 借申请码访问别的路径到不了设备侧:申请前缀下只认那两条
    expect((await request(port, 'POST', '/lab-apply/rpc', Buffer.from('{}'))).status).toBe(404)
    expect((await request(port, 'GET', '/lab-apply/catalog/extra')).status).toBe(404)
    // 会被归一化到网关自己路由的路径(这里是 /ws)按原有规则处理:GET 不是升级请求
    expect((await request(port, 'GET', '/lab-apply/../ws')).status).toBe(426)
    expect(routes.submit).toHaveBeenCalledTimes(0)
  })

  it('校验失败按问题码回给申请人;实现方的意外错误不外泄细节', async () => {
    let outcome: 'lab-disabled' | 'invalid' | 'crash' = 'lab-disabled'
    const port = await start({
      catalog: async () => {
        throw new LabApplicationError('实验室已在设置里关闭', 409, 'lab_disabled')
      },
      submit: async () => {
        if (outcome === 'lab-disabled') throw new LabApplicationError('实验室已在设置里关闭', 409, 'lab_disabled')
        if (outcome === 'invalid') throw new LabApplicationError('请填写申请人姓名', 400, 'invalid_application')
        throw new Error('EACCES: C:\\Users\\teacher\\eaa-data\\lab\\applications.json')
      },
    })

    const catalog = await request(port, 'GET', '/lab-apply/catalog')
    expect(catalog.status).toBe(409)
    expect(catalog.json).toEqual({ error: 'lab_disabled', message: '实验室已在设置里关闭' })

    const disabled = await request(port, 'POST', '/lab-apply/submit', Buffer.from('{}'))
    expect(disabled.status).toBe(409)
    expect(disabled.json).toMatchObject({ error: 'lab_disabled' })

    outcome = 'invalid'
    const invalid = await request(port, 'POST', '/lab-apply/submit', Buffer.from('{}'))
    expect(invalid.status).toBe(400)
    expect(invalid.json).toEqual({ error: 'invalid_application', message: '请填写申请人姓名' })

    outcome = 'crash'
    const crashed = await request(port, 'POST', '/lab-apply/submit', Buffer.from('{}'))
    expect(crashed.status).toBe(500)
    expect(crashed.json).toEqual({ error: 'internal', message: '提交失败，请稍后重试。' })
    expect(crashed.text).not.toContain('EACCES')
    expect(crashed.text).not.toContain('applications.json')
  })

  it('没装配申请路由的网关(局域网 / 内部宿主)上这两个路径不是申请接口', async () => {
    const port = await start()
    const response = await request(port, 'GET', '/lab-apply/catalog')
    expect(response.type).not.toContain('application/json')
    expect(response.json).toBeNull()
  })
})

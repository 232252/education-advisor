// =============================================================
// feishuApiRequest — 错误可诊断性
// 旧实现不查 res.ok:HTML 错误页 res.json() 抛裸 SyntaxError;
// code 缺失时报 "code=undefined"。错误必须带 HTTP 状态与 path。
// =============================================================

import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getTenantToken: vi.fn(async () => ({ token: 'test-token' })),
  fetchImpl: vi.fn(),
}))

vi.mock('../../src/main/services/feishu/token', () => ({
  getTenantToken: mocks.getTenantToken,
}))

vi.mock('../../src/main/services/feishu/config', () => ({
  getApiBase: () => 'https://open.feishu.test',
  FEISHU_FETCH_TIMEOUT_MS: 15_000,
}))

const { feishuApiRequest } = await import('../../src/main/services/feishu/request')

const OPTS = {
  appId: 'cli_test',
  appSecret: 'secret',
  domain: 'feishu' as const,
  path: '/im/v1/messages',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.fetchImpl.mockReset()
})

describe('feishuApiRequest — 错误可诊断性', () => {
  it('HTTP 错误页(非 JSON)抛出含状态与 path 的错误,而非裸 SyntaxError', async () => {
    mocks.fetchImpl.mockImplementation(async () =>
      new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    )
    vi.stubGlobal('fetch', mocks.fetchImpl)
    const err = await feishuApiRequest(OPTS).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('502')
    expect((err as Error).message).toContain('/im/v1/messages')
  })

  it('HTTP 非 2xx 但 JSON 无 code → 错误含状态,不报 code=undefined', async () => {
    mocks.fetchImpl.mockImplementation(async () => jsonResponse({ error: 'server busy' }, 503))
    vi.stubGlobal('fetch', mocks.fetchImpl)
    const err = await feishuApiRequest(OPTS).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('503')
    expect((err as Error).message).not.toContain('code=undefined')
  })

  it('业务 code!==0 → 错误含 code 与 msg(回归锚)', async () => {
    mocks.fetchImpl.mockImplementation(async () =>
      jsonResponse({ code: 99991663, msg: 'token invalid' }),
    )
    vi.stubGlobal('fetch', mocks.fetchImpl)
    const err = await feishuApiRequest(OPTS).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('99991663')
    expect((err as Error).message).toContain('token invalid')
  })

  it('code===0 → 返回数据(回归锚)', async () => {
    mocks.fetchImpl.mockImplementation(async () =>
      jsonResponse({ code: 0, msg: 'ok', data: { x: 1 } }),
    )
    vi.stubGlobal('fetch', mocks.fetchImpl)
    const result = await feishuApiRequest<{ code: number; data: { x: number } }>(OPTS)
    expect(result.data).toEqual({ x: 1 })
  })
})

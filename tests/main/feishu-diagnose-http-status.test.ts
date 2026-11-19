// batch 136 — 飞书诊断鉴权步裸 res.json()(batch121 同型漏网)
// 无 res.ok 检查,网关 502 HTML → SyntaxError 落 catch,detail 为
// "Unexpected token…"、建议"检查网络",把服务端故障误诊为本地网络。
// token.ts/request.ts 已修同型。契约: 非 2xx 先抛带状态码错误。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.hoisted(() => vi.fn())
vi.stubGlobal('fetch', fetchMock)

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => ({ address: '1.2.3.4' })),
}))

import { diagnoseConnection } from '../../src/main/services/feishu/diagnose'

describe('diagnoseConnection — 鉴权步 HTTP 状态', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('502 非 JSON 响应 detail 含状态码(缺陷形态: 误诊本地网络)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'HEAD') return { status: 200 }
      if (String(url).includes('tenant_access_token')) {
        return {
          ok: false,
          status: 502,
          json: async () => {
            throw new SyntaxError('Unexpected token <')
          },
        }
      }
      return { status: 401 } // ws endpoint
    })
    const result = await diagnoseConnection('cli_a', 'secret', 'feishu')
    const authStep = result.steps.find((s) => s.name === '凭证校验')
    expect(authStep?.status).toBe('fail')
    expect(authStep?.detail).toContain('502')
  })

  it('200 正常鉴权照常 pass(回归锚)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'HEAD') return { status: 200 }
      if (String(url).includes('tenant_access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0, tenant_access_token: 'tok', expire: 7200 }),
        }
      }
      return { status: 401 }
    })
    const result = await diagnoseConnection('cli_a', 'secret', 'feishu')
    const authStep = result.steps.find((s) => s.name === '凭证校验')
    expect(authStep?.status).toBe('pass')
  })

  it('200 业务错误码照常 fail(回归锚)', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'HEAD') return { status: 200 }
      if (String(url).includes('tenant_access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 10001, msg: 'invalid secret' }),
        }
      }
      return { status: 401 }
    })
    const result = await diagnoseConnection('cli_a', 'secret', 'feishu')
    const authStep = result.steps.find((s) => s.name === '凭证校验')
    expect(authStep?.status).toBe('fail')
    expect(authStep?.detail).toContain('10001')
  })
})
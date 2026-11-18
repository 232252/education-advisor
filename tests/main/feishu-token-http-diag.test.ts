// batch 121 — feishu token 未套用 request.ts 已修的非 JSON/HTTP 错误诊断
// 裸 await res.json() 无 try/catch 也不查 res.ok;网关 502 HTML 页抛裸
// SyntaxError 无诊断信息。request.ts 注释明确修过同型,token 路径漏网。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.hoisted(() => vi.fn())
vi.stubGlobal('fetch', fetchMock)

import { clearTokenCache, getTenantToken } from '../../src/main/services/feishu/token'

describe('getTenantToken — HTTP/JSON 错误诊断', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearTokenCache()
  })
  afterEach(() => {
    clearTokenCache()
  })

  it('502 非 JSON 响应错误含 HTTP 状态(缺陷形态: 裸 SyntaxError)', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      },
    })
    await expect(getTenantToken('appA', 'secret', 'feishu')).rejects.toThrow(/502/)
  })

  it('200 但 JSON 解析失败错误可诊断', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON')
      },
    })
    await expect(getTenantToken('appA', 'secret', 'feishu')).rejects.toThrow(/token|JSON|响应/i)
  })

  it('正常响应照常(回归锚)', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ code: 0, tenant_access_token: 'tok', expire: 7200 }),
    })
    const r = await getTenantToken('appA', 'secret', 'feishu')
    expect(r.token).toBe('tok')
  })
})
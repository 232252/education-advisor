// batch 118 — token in-flight 单槽位:异 appId 并发使先到者去重失效
// B 创建时覆盖 A 的槽,A 的第三个并发调用不复用、重复 fetch。
// 注释承诺"同 appId 并发复用"。修复: 改 Map<appId+domain, promise>。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.hoisted(() => vi.fn())
vi.stubGlobal('fetch', fetchMock)

import { clearTokenCache, getTenantToken } from '../../src/main/services/feishu/token'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function tokenResponse(token: string) {
  return { ok: true, status: 200, json: async () => ({ code: 0, tenant_access_token: token, expire: 7200 }) }
}

describe('getTenantToken — 异 appId 并发去重', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearTokenCache()
  })
  afterEach(() => {
    clearTokenCache()
  })

  it('A 在途时 B 插入,A 的后续并发仍复用(缺陷形态: A 重复 fetch)', async () => {
    const gateA = deferred<ReturnType<typeof tokenResponse>>()
    const gateB = deferred<ReturnType<typeof tokenResponse>>()
    fetchMock.mockImplementation((url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { app_id: string }
      return body.app_id === 'appA' ? gateA.promise : gateB.promise
    })
    const a1 = getTenantToken('appA', 'secretA', 'feishu')
    const b1 = getTenantToken('appB', 'secretB', 'feishu')
    // A 的第三个并发调用 — 槽被 B 覆盖后原实现会再发一次 fetch
    const a2 = getTenantToken('appA', 'secretA', 'feishu')
    gateA.resolve(tokenResponse('tokA'))
    gateB.resolve(tokenResponse('tokB'))
    const [ra1, rb1, ra2] = await Promise.all([a1, b1, a2])
    expect(ra1.token).toBe('tokA')
    expect(ra2.token).toBe('tokA')
    expect(rb1.token).toBe('tokB')
    const aCalls = fetchMock.mock.calls.filter(
      (c) => (JSON.parse((c[1] as { body: string }).body) as { app_id: string }).app_id === 'appA',
    )
    expect(aCalls).toHaveLength(1)
  })

  it('同 appId 并发复用(回归锚)', async () => {
    const gate = deferred<ReturnType<typeof tokenResponse>>()
    fetchMock.mockImplementation(() => gate.promise)
    const p1 = getTenantToken('appA', 'secretA', 'feishu')
    const p2 = getTenantToken('appA', 'secretA', 'feishu')
    gate.resolve(tokenResponse('tokA'))
    await Promise.all([p1, p2])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
// batch 134 — clearTokenCache 后在途请求写回旧 token(缺代际守卫)
// A 在途→换密钥 clearTokenCache→B 新 fetch 先回→A 慢回写回旧密钥 token
// →后续命中缓存用已失效凭证直到过期。修复: 模块级 epoch,写回前比对。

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

describe('getTenantToken — clear 期间在途写回', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearTokenCache()
  })
  afterEach(() => {
    clearTokenCache()
  })

  it('clear 后旧在途慢回不得覆盖新 token(缺陷形态: 旧凭证写回)', async () => {
    const gateA = deferred<ReturnType<typeof tokenResponse>>()
    const gateB = deferred<ReturnType<typeof tokenResponse>>()
    let call = 0
    fetchMock.mockImplementation(() => (++call === 1 ? gateA.promise : gateB.promise))
    // A: 旧密钥在途
    const pA = getTenantToken('appA', 'old-secret', 'feishu')
    // 换密钥清缓存
    clearTokenCache()
    // B: 新密钥发起
    const pB = getTenantToken('appA', 'new-secret', 'feishu')
    // B 先回,A 慢回
    gateB.resolve(tokenResponse('tokB'))
    const rB = await pB
    expect(rB.token).toBe('tokB')
    gateA.resolve(tokenResponse('tokA'))
    await pA
    // 后续获取须命中 B 的新 token,不得被 A 的旧 token 覆盖
    const rNext = await getTenantToken('appA', 'new-secret', 'feishu')
    expect(rNext.token).toBe('tokB')
    expect(fetchMock).toHaveBeenCalledTimes(2) // 未因旧缓存失效再发
  })

  it('无 clear 时正常缓存命中(回归锚)', async () => {
    fetchMock.mockResolvedValue(tokenResponse('tokA'))
    const r1 = await getTenantToken('appA', 'secret', 'feishu')
    const r2 = await getTenantToken('appA', 'secret', 'feishu')
    expect(r1.token).toBe('tokA')
    expect(r2.token).toBe('tokA')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
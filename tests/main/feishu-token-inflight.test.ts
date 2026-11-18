// =============================================================
// feishu token — 异 appId 并发时 in-flight 槽不得被误清
//
// 缺陷: finally 无条件 tokenFetchInFlight=null。A/B 两 appId 并发,
// A 先完成把 B 的 in-flight 清掉 → B 的第三个并发调用方重复发起 fetch。
// 契约: 只清理属于自己的槽(按引用判定)。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTokenCache, getTenantToken } from '../../src/main/services/feishu/token'

const realFetch = globalThis.fetch

function deferredResponse(token: string) {
  let resolve!: () => void
  const gate = new Promise<void>((r) => {
    resolve = r
  })
  const impl = vi.fn(async () => {
    await gate
    return {
      ok: true,
      status: 200,
      json: async () => ({ code: 0, tenant_access_token: token, expire: 7200 }),
    } as Response
  })
  return { impl, release: resolve }
}

beforeEach(() => {
  clearTokenCache()
})

afterEach(() => {
  globalThis.fetch = realFetch
  clearTokenCache()
  vi.restoreAllMocks()
})

describe('getTenantToken — 异 appId 并发', () => {
  it('A 先完成不得清掉 B 的 in-flight:B 的并发调用复用同一 fetch', async () => {
    const a = deferredResponse('tk-A')
    const b = deferredResponse('tk-B')
    const calls: string[] = []
    globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? '{}') as { app_id: string }
      calls.push(body.app_id)
      return body.app_id === 'app-A' ? a.impl() : b.impl()
    }) as unknown as typeof fetch

    const pa = getTenantToken('app-A', 'sec', 'feishu')
    const pb1 = getTenantToken('app-B', 'sec', 'feishu')
    // A 先完成 → 其 finally 触发
    a.release()
    await pa
    // B 仍在途:第三个 B 调用必须复用 in-flight,不得再发 fetch
    const pb2 = getTenantToken('app-B', 'sec', 'feishu')
    b.release()
    await Promise.all([pb1, pb2])

    expect(calls.filter((c) => c === 'app-B')).toHaveLength(1)
    expect(calls.filter((c) => c === 'app-A')).toHaveLength(1)
  })

  it('同 appId 并发仍复用(原有语义不变)', async () => {
    const a = deferredResponse('tk-A')
    let n = 0
    globalThis.fetch = vi.fn(async () => {
      n++
      return a.impl()
    }) as unknown as typeof fetch
    const p1 = getTenantToken('app-A', 'sec', 'feishu')
    const p2 = getTenantToken('app-A', 'sec', 'feishu')
    a.release()
    await Promise.all([p1, p2])
    expect(n).toBe(1)
  })
})
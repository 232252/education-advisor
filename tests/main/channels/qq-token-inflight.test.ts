// =============================================================
// batch 75 — QQ getToken 并发须 in-flight 去重(防官方限流)
// 缺陷: 冷启动/过期瞬间多个会话并发回复,每个 getToken 都看到
// tokenCache=null(或过期),各自 POST token 接口。token.ts 注释自证
// "每条消息重取 token 易触发官方限流",但只防脏 expires_in 未防并发。
// 契约: 并发 getToken 复用同一 in-flight fetch,仅请求一次。
// 手法同 feishu-token-inflight.test(deferred fetch 控制时序)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import { QqApiClient } from '../../../src/main/services/channels/adapters/qq/api'
import type { FetchLike } from '../../../src/main/services/channels/adapters/qq/token'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function tokenResponse(token: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ access_token: token, expires_in: 7200 }),
    text: async () => '',
  } as unknown as Response
}

describe('QqApiClient.getToken — 并发 in-flight 去重', () => {
  it('冷启动并发两次 getToken: fetch 仅一次,两调用拿同一 token', async () => {
    const gate = deferred<Response>()
    const fetchImpl = vi.fn<FetchLike>(() => gate.promise)
    const client = new QqApiClient('app-1', 'secret-1', undefined, fetchImpl)

    const p1 = client.getToken()
    const p2 = client.getToken()
    // 两次调用都已发起,但 fetch 应只被调一次(第二次复用 in-flight)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    gate.resolve(tokenResponse('tok-A'))
    const [t1, t2] = await Promise.all([p1, p2])
    expect(t1).toBe('tok-A')
    expect(t2).toBe('tok-A')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('in-flight 完成后再取: 命中缓存不再 fetch(回归锚)', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => tokenResponse('tok-B'))
    const client = new QqApiClient('app-2', 'secret-2', undefined, fetchImpl)
    await client.getToken()
    await client.getToken()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('in-flight 失败后重试: 重新发起 fetch(回归锚)', async () => {
    const gate = deferred<Response>()
    const fetchImpl = vi.fn<FetchLike>()
    fetchImpl.mockImplementationOnce(() => gate.promise)
    fetchImpl.mockImplementationOnce(async () => tokenResponse('tok-C'))
    const client = new QqApiClient('app-3', 'secret-3', undefined, fetchImpl)

    const p1 = client.getToken()
    const p2 = client.getToken()
    gate.reject(new Error('network down'))
    await expect(p1).rejects.toThrow('network down')
    await expect(p2).rejects.toThrow('network down')
    // 失败后槽已清,重试可重新 fetch
    const t3 = await client.getToken()
    expect(t3).toBe('tok-C')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
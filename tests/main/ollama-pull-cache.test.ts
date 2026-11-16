// =============================================================
// batch 81 — ollama pullModel 成功须清模块级模型缓存(功能丢失)
// models.ts 缓存仅 deleteModel 清;首模型拉取成功后 30s 负缓存内,
// agent execution 走非 fresh listModels 仍返回 [] → 报"无可用模型"。
// 契约: 拉取成功后非 fresh listModels 立即反映新模型(对称 batch42 删除侧)。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

beforeEach(() => {
  // resetAllMocks 清残留 mockResolvedValueOnce 队列(上一用例未消费的响应
  // 会漏到下一用例致假红);clearAllMocks 只清调用记录不清实现队列。
  vi.resetAllMocks()
  vi.stubGlobal('fetch', mocks.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
  // 模块级缓存随 import 驻留;用例末尾重置,下一用例重新 import 取全新缓存
  vi.resetModules()
})

function tagsResponse(models: Array<{ name: string }>) {
  return { ok: true, json: async () => ({ models }) } as unknown as Response
}

function pullSuccessStream() {
  const enc = new TextEncoder()
  const chunks = [enc.encode('{"status":"pulling manifest"}\n'), enc.encode('{"status":"success"}\n')]
  let i = 0
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined },
      }),
    },
  } as unknown as Response
}

describe('ollama pullModel — 缓存失效', () => {
  it('首模型拉取成功后非 fresh listModels 立即含新模型', async () => {
    const { listModels } = await import('../../src/main/services/ollama/models')
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    // 首次列表为空(建立 30s 负缓存)
    mocks.fetch.mockResolvedValueOnce(tagsResponse([]))
    const before = await listModels()
    expect(before).toEqual([])

    // 拉取成功
    mocks.fetch.mockResolvedValueOnce(pullSuccessStream())
    const state = { abortController: null }
    const res = await pullModel(state, 'qwen3:1.7b', () => {})
    expect(res.success).toBe(true)

    // 拉取后服务返回新模型;非 fresh 路径不得返回缓存的空列表
    mocks.fetch.mockResolvedValueOnce(tagsResponse([{ name: 'qwen3:1.7b' }]))
    const after = await listModels()
    expect(after.map((m) => m.name)).toContain('qwen3:1.7b')
  })

  it('拉取失败不清缓存(回归锚: 负缓存仍挡重复探测)', async () => {
    const { listModels } = await import('../../src/main/services/ollama/models')
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    mocks.fetch.mockResolvedValueOnce(tagsResponse([]))
    await listModels()
    // 拉取失败(HTTP 错误)
    mocks.fetch.mockResolvedValueOnce({ ok: false, status: 500 } as unknown as Response)
    const state = { abortController: null }
    const res = await pullModel(state, 'bad', () => {})
    expect(res.success).toBe(false)
    // 失败后不应额外触发 tags 请求(缓存未清,非 fresh 直接返回缓存)
    const after = await listModels()
    expect(after).toEqual([])
    // fetch 仅调用 2 次(首 tags + pull),失败后 listModels 命中缓存不再 fetch
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
  })
})
// =============================================================
// batch 42 — ollama deleteModel 成功须清模块级模型缓存
// deleteModel 成功不清 cache;agent execution 走非 fresh 路径,
// 删后 10s 正缓存内仍认为已删模型存在。契约: 删除成功后 listModels
// (非 fresh)立即反映删除,不返回缓存的旧列表。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('fetch', mocks.fetch)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function tagsResponse(models: Array<{ name: string }>) {
  return { ok: true, json: async () => ({ models }) } as unknown as Response
}

describe('ollama deleteModel — 缓存失效', () => {
  it('删除成功后非 fresh listModels 立即反映删除', async () => {
    const { listModels, deleteModel } = await import('../../src/main/services/ollama/models')
    // 首次列表: 含 llama3(建立正缓存)
    mocks.fetch.mockResolvedValueOnce(tagsResponse([{ name: 'llama3' }]))
    const before = await listModels()
    expect(before.map((m) => m.name)).toContain('llama3')

    // 删除成功
    mocks.fetch.mockResolvedValueOnce({ ok: true } as unknown as Response)
    const del = await deleteModel('llama3')
    expect(del.success).toBe(true)

    // 删除后服务返回空列表;非 fresh 路径不得返回缓存旧列表
    mocks.fetch.mockResolvedValueOnce(tagsResponse([]))
    const after = await listModels()
    expect(after.map((m) => m.name)).not.toContain('llama3')
  })
})
// =============================================================
// batch 103 — 在线模型列表无效条目未过滤
// /models 返回 data:[{object:'model'}](缺 id)或 id:42 时直 map 产出
// id=undefined/number 的 ModelInfo 进选择器,选中后请求体 model 字段
// 非法,对话必败且无从排查。
// 契约: 缺 id/非字符串 id/空串 id 条目被滤;合法条目照常。
// =============================================================

import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const { OnlineModelsFetcher } = await import('../../src/main/services/pi-ai/model-fetch')

const sampleModel = {
  id: 'sample',
  api: 'openai-completions',
  contextWindow: 32768,
  maxTokens: 4096,
  reasoning: false,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
} as never

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubFetch(data: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ data }),
    })),
  )
}

describe('OnlineModelsFetcher — 无效条目过滤', () => {
  it('缺 id/非字符串 id/空串 id 被滤,合法条目保留', async () => {
    stubFetch([{ object: 'model' }, { id: 42 }, { id: '' }, { id: 'gpt-valid' }])
    const fetcher = new OnlineModelsFetcher()
    const out = await (fetcher as unknown as {
      doFetchOnlineModels: (
        providerId: string,
        baseUrl: string,
        apiKey: string | undefined,
        models: unknown[],
        sample: unknown,
      ) => Promise<Array<{ id: string }>>
    }).doFetchOnlineModels('openai', 'https://api.test/v1', 'k', [], sampleModel)
    expect(out.map((m) => m.id)).toEqual(['gpt-valid'])
  })

  it('全部合法时照常(回归锚)', async () => {
    stubFetch([{ id: 'm1' }, { id: 'm2' }])
    const fetcher = new OnlineModelsFetcher()
    const out = await (fetcher as unknown as {
      doFetchOnlineModels: (
        providerId: string,
        baseUrl: string,
        apiKey: string | undefined,
        models: unknown[],
        sample: unknown,
      ) => Promise<Array<{ id: string }>>
    }).doFetchOnlineModels('openai', 'https://api.test/v1', 'k', [], sampleModel)
    expect(out.map((m) => m.id)).toEqual(['m1', 'm2'])
  })
})

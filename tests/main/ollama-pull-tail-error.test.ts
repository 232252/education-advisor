// =============================================================
// batch 77 — ollama pull 流式解析: 尾行不得丢弃 + error 须带文案
// 缺陷: ① done 后残留 buffer 不处理、decoder.decode() 不 flush —
// 末行 {"status":"success"} 无换行即被丢,下载完成报失败(诱发重复 pull);
// ② {"error":"..."} 只透传 onProgress,返回值 {success:false} 无 error
// 文案,磁盘满/模型名错时 UI 无法归因。
// 契约: 无换行尾行 success 仍判成功;error 事件返回含错误文案。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PullState } from '../../src/main/services/ollama/pull'

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', mocks.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

/** 可控流: push 原始字节(可不自带换行) / 结束 */
function controllableStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  const enc = new TextEncoder()
  return {
    stream,
    pushRaw: (s: string) => controller.enqueue(enc.encode(s)),
    close: () => controller.close(),
  }
}

describe('ollama pullModel — 尾行与错误文案', () => {
  it('末行 success 无换行: 仍判成功(不丢尾行)', async () => {
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    const state: PullState = { abortController: null }
    const s = controllableStream()
    mocks.fetch.mockResolvedValueOnce({ ok: true, body: s.stream } as unknown as Response)
    const p = pullModel(state, 'model-a', () => {})
    await Promise.resolve()
    // 进度行带换行,末行 success 不带换行
    s.pushRaw(JSON.stringify({ status: 'pulling manifest' }) + '\n')
    s.pushRaw(JSON.stringify({ status: 'success' }))
    s.close()
    const r = await p
    expect(r.success).toBe(true)
  })

  it('error 事件: 返回含错误文案(可归因)', async () => {
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    const state: PullState = { abortController: null }
    const s = controllableStream()
    mocks.fetch.mockResolvedValueOnce({ ok: true, body: s.stream } as unknown as Response)
    const p = pullModel(state, 'no-such-model', () => {})
    await Promise.resolve()
    s.pushRaw(JSON.stringify({ error: 'pull model manifest: file does not exist' }) + '\n')
    s.close()
    const r = await p
    expect(r.success).toBe(false)
    expect(r.error).toContain('file does not exist')
  })

  it('带换行的 success 正常判成功(回归锚)', async () => {
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    const state: PullState = { abortController: null }
    const s = controllableStream()
    mocks.fetch.mockResolvedValueOnce({ ok: true, body: s.stream } as unknown as Response)
    const p = pullModel(state, 'model-b', () => {})
    await Promise.resolve()
    s.pushRaw(JSON.stringify({ status: 'success' }) + '\n')
    s.close()
    const r = await p
    expect(r.success).toBe(true)
  })
})
// =============================================================
// batch 42 — ollama pullModel 并发不得覆盖/误清 abortController 槽
// 并发 pull 直接覆盖 state.abortController(前者失控);先完成者
// finally 置 null,后者仍在下载但槽已空(取消链路失效)。
// 契约: 已有 pull 在途时第二次 pull 拒绝(不覆盖槽);在途 pull 结束
// 前槽不被误清。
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

/** 可控流: 手动 push 行 / 结束 */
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
    push: (line: string) => controller.enqueue(enc.encode(line + '\n')),
    close: () => controller.close(),
  }
}

describe('ollama pullModel — 并发槽守卫', () => {
  it('在途 pull 未结束时第二次 pull 不覆盖槽', async () => {
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    const state: PullState = { abortController: null }
    const s1 = controllableStream()
    mocks.fetch.mockResolvedValueOnce({ ok: true, body: s1.stream } as unknown as Response)

    const p1 = pullModel(state, 'model-a', () => {})
    await Promise.resolve()
    await Promise.resolve()
    const firstController = state.abortController
    expect(firstController).not.toBeNull()

    // 第二次 pull: 槽已被占,应拒绝而非覆盖
    const r2 = await pullModel(state, 'model-b', () => {})
    expect(r2.success).toBe(false)
    // 槽仍指向第一个 pull 的控制器(未被覆盖/清空)
    expect(state.abortController).toBe(firstController)

    // 收尾第一个 pull
    s1.push(JSON.stringify({ status: 'success' }))
    s1.close()
    await p1
  })

  it('单个 pull 正常完成后清槽(回归锚)', async () => {
    const { pullModel } = await import('../../src/main/services/ollama/pull')
    const state: PullState = { abortController: null }
    const s1 = controllableStream()
    mocks.fetch.mockResolvedValueOnce({ ok: true, body: s1.stream } as unknown as Response)
    const p1 = pullModel(state, 'model-a', () => {})
    await Promise.resolve()
    s1.push(JSON.stringify({ status: 'success' }))
    s1.close()
    const r = await p1
    expect(r.success).toBe(true)
    expect(state.abortController).toBeNull()
  })
})
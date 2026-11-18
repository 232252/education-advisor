// =============================================================
// feishu api — 卡片文本必须按 UTF-8 字节截断(30KB 限制)
//
// 缺陷: clampCardText 按 UTF-16 字符数 28000 截断,中文≈3字节/字,
// 28000 中文字 ≈ 84KB 远超卡片 30KB 上限 → 长中文流式帧全被官方拒绝,
// 卡片永远停在占位文本。契约: 截断后 content 的 UTF-8 字节数 ≤ 30KB。
// =============================================================

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { updateCardElement } from '../../src/main/services/channels/adapters/feishu/api'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

function captureFetch() {
  const calls: Array<{ body: string }> = []
  globalThis.fetch = vi.fn(async (_url: unknown, init?: { body?: string }) => {
    calls.push({ body: init?.body ?? '' })
    return { ok: true, status: 200, json: async () => ({ code: 0 }) } as Response
  }) as unknown as typeof fetch
  return calls
}

describe('updateCardElement — 字节级截断', () => {
  it('长中文文本截断后 UTF-8 字节数不超过 30KB', async () => {
    const calls = captureFetch()
    const longChinese = '这是一段很长的中文批改意见。'.repeat(3000) // ~39000 字 ≈ 117KB
    const ok = await updateCardElement('tk', 'card1', longChinese, 1)
    expect(ok).toBe(true)
    expect(calls).toHaveLength(1)
    const body = JSON.parse(calls[0].body) as { content: string }
    const bytes = Buffer.byteLength(body.content, 'utf-8')
    expect(bytes).toBeLessThanOrEqual(30 * 1024)
    // 截断须有提示且保留开头内容
    expect(body.content.startsWith('这是一段很长的中文批改意见。')).toBe(true)
    expect(body.content).toContain('截断')
  })

  it('短文本原样透传', async () => {
    const calls = captureFetch()
    await updateCardElement('tk', 'card1', '你好', 1)
    const body = JSON.parse(calls[0].body) as { content: string }
    expect(body.content).toBe('你好')
  })

  it('长英文文本同样受字节上限约束', async () => {
    const calls = captureFetch()
    await updateCardElement('tk', 'card1', 'a'.repeat(40000), 1)
    const body = JSON.parse(calls[0].body) as { content: string }
    expect(Buffer.byteLength(body.content, 'utf-8')).toBeLessThanOrEqual(30 * 1024)
  })

  it('截断不产生半个多字节字符(UTF-8 往返无损)', async () => {
    const calls = captureFetch()
    // 构造截断边界恰落在多字节字符中间的场景
    const text = `${'a'.repeat(27990)}中文中文中文`.repeat(50)
    await updateCardElement('tk', 'card1', text, 1)
    const body = JSON.parse(calls[0].body) as { content: string }
    expect(body.content).not.toContain('\uFFFD')
    expect(Buffer.from(body.content, 'utf-8').toString('utf-8')).toBe(body.content)
  })
})
// batch 127 — clampCardText 未计 JSON 转义膨胀,高转义文本超 30KB 被拒
// 按原始 UTF-8 字节截到 28KB 仅留 2KB 给结构/转义;双层 JSON.stringify 后
// 换行/引号/控制符各膨胀 2-6 倍。1.4 万个换行(28KB)序列化后≈56KB,
// 流式帧全被官方拒收卡片停占位。契约: 序列化后请求体 ≤30KB。

import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const fetchMock = vi.hoisted(() => vi.fn())
vi.stubGlobal('fetch', fetchMock)

import { updateCardElement } from '../../src/main/services/channels/adapters/feishu/api'

describe('clampCardText — 转义膨胀预算', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ code: 0 }) })
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('高转义文本序列化后请求体不超 30KB(缺陷形态: ≈56KB 被拒)', async () => {
    const text = '\n'.repeat(20000) // 原始 20KB,转义后 40KB+
    await updateCardElement('tok', 'card-1', text, 2)
    const body = fetchMock.mock.calls[0]![1].body as string
    expect(Buffer.byteLength(body, 'utf-8')).toBeLessThanOrEqual(30 * 1024)
  })

  it('引号密集文本同样不超限', async () => {
    const text = '"'.repeat(20000)
    await updateCardElement('tok', 'card-1', text, 2)
    const body = fetchMock.mock.calls[0]![1].body as string
    expect(Buffer.byteLength(body, 'utf-8')).toBeLessThanOrEqual(30 * 1024)
  })

  it('普通中文长文本照常截断(回归锚)', async () => {
    const text = '中'.repeat(20000) // 60KB 原始
    await updateCardElement('tok', 'card-1', text, 2)
    const body = fetchMock.mock.calls[0]![1].body as string
    expect(Buffer.byteLength(body, 'utf-8')).toBeLessThanOrEqual(30 * 1024)
    expect(body).toContain('已截断')
  })

  it('短文本原样(回归锚)', async () => {
    await updateCardElement('tok', 'card-1', '短文本', 2)
    const body = fetchMock.mock.calls[0]![1].body as string
    expect(body).toContain('短文本')
    expect(body).not.toContain('已截断')
  })
})
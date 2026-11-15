// =============================================================
// batch 34 — 扫描页加载失败不得错位批注
// 原中间页 readPaperFile 失败即 continue,urls 数组短于 files,
// PaperScanPages 按数组下标匹配 overlay.page(原始文件索引)→ 后续页
// 批注整体错贴到前一页。契约: 失败页占位空串,保持下标与文件索引对齐。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const readPaperFile = vi.fn()
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { readPaperFile } }),
}))

import { loadPaperImageUrls } from '../../../../src/renderer/pages/Grading/lib/paper-images'

const paper = {
  id: `paper-${Date.now()}`,
  files: [
    { name: 'p1.jpg', storedName: 'p1.jpg', mime: 'image/jpeg', bytes: 1 },
    { name: 'p2.jpg', storedName: 'p2.jpg', mime: 'image/jpeg', bytes: 1 },
    { name: 'p3.jpg', storedName: 'p3.jpg', mime: 'image/jpeg', bytes: 1 },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadPaperImageUrls — 失败页占位对齐', () => {
  it('中间页失败 → 占位空串,后续页下标不偏移', async () => {
    readPaperFile.mockImplementation(async (_t: string, stored: string) => {
      if (stored === 'p2.jpg') return { success: false }
      return { success: true, data: { mime: 'image/jpeg', base64: `B64-${stored}` } }
    })
    const urls = await loadPaperImageUrls('task-1', paper)
    // 长度与文件数一致(下标对齐 overlay.page)
    expect(urls).toHaveLength(3)
    expect(urls[0]).toContain('B64-p1.jpg')
    expect(urls[1]).toBe('') // 失败页占位
    expect(urls[2]).toContain('B64-p3.jpg') // 第三页仍在下标 2
  })
})
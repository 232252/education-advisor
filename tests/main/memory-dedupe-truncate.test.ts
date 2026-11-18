// batch 123 — save_memory 去重刷新误报截断
// wasTruncated = entry.content.length < content.length;dedupeKey 去空白,
// 已存"你好世界"(4)再存"你 好 世 界"(7)命中去重返回旧条目 → 4<7 误报
// "已被截断",误导模型压缩重存。去重命中时不应报截断。

import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { tmpDir } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('node:path') as typeof import('node:path')
  return {
    tmpDir: path.join(os.tmpdir(), `mem-dedupe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { createMemoryTool } from '../../src/main/services/agent/memory-tool'

function textOf(r: unknown): string {
  return (r as { content: Array<{ text: string }> }).content[0].text
}

describe('save_memory — 去重不误报截断', () => {
  beforeAll(async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    vi.restoreAllMocks()
  })

  it('空白变体命中去重不报截断(缺陷形态: 4<7 误报)', async () => {
    const tool = createMemoryTool('dedupe-agent')
    const r1 = await tool.execute('t1', { content: '你好世界', category: 'fact' })
    expect(textOf(r1)).toContain('已保存')
    const r2 = await tool.execute('t2', { content: '你 好 世 界', category: 'fact' })
    const text = textOf(r2)
    expect(text).toContain('已存在相同内容')
    expect(text).not.toContain('截断')
  })

  it('真截断照常提示(回归锚)', async () => {
    const tool = createMemoryTool('dedupe-agent')
    const long = '长'.repeat(600)
    const r = await tool.execute('t3', { content: long, category: 'fact' })
    expect(textOf(r)).toContain('截断')
  })
})
// =============================================================
// batch 103 — 记忆截断劈代理对(batch96 漏网消费方)
// addEntry fullTrimmed.slice(0,500) 与注入 truncateAtSentence
// text.slice(0,max) 未用 truncateUtf16Safe: 第 499/max-1 位为高代理
// 时落盘/注入孤立代理 → prompt 乱码。
// 契约: 存储与注入截断均无孤立代理项;正常内容不变。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `memory-surrogate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { memoryService } = await import('../../src/main/services/agent/memory-service')

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('memory addEntry — 存储截断码点安全', () => {
  it('第 500 单元恰为高代理时不落孤立代理(缺陷形态: slice 直劈)', async () => {
    // 499 个 ASCII + emoji(2 单元) → 截断点 500 落在 emoji 中间
    const content = `${'a'.repeat(499)}😀${'b'.repeat(50)}`
    const entry = await memoryService.addEntry('agent-sur', content)
    expect(LONE.test(entry.content)).toBe(false)
    expect(entry.content.length).toBeLessThanOrEqual(500)
  })

  it('注入段无孤立代理(长记忆含 emoji 密集)', async () => {
    const content = `${'😀'.repeat(300)}结尾`
    await memoryService.addEntry('agent-sur2', content)
    const section = await memoryService.getMemorySection('agent-sur2')
    expect(LONE.test(section)).toBe(false)
  })

  it('短内容原样(回归锚)', async () => {
    const entry = await memoryService.addEntry('agent-sur3', '教师偏好简洁回复')
    expect(entry.content).toBe('教师偏好简洁回复')
  })
})

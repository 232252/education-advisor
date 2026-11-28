// =============================================================
// batch 102 — readReport 子串拒名与 listReports 不一致
// fileName.includes('..') 拒绝合法名 'a..b.md'(Windows 合法,
// listReports 会列出) → 列表可见点击必报"非法文件名"。
// 契约: 无路径分隔符的单段文件名(含 '..' 子串)可读;真穿越仍拒。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `reports-dot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({
  app: { getPath: () => tmpDir, isPackaged: false },
}))
vi.mock('../../src/main/services/paths', () => ({
  resolveAgentOutputsDir: () => tmpDir,
}))

const { listReports, readReport } = await import('../../src/main/services/reports-service')

beforeAll(async () => {
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.writeFile(path.join(tmpDir, 'a..b.md'), '# 合法双点名', 'utf-8')
  await fsp.writeFile(path.join(tmpDir, 'normal.md'), '# 正常', 'utf-8')
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('readReport — 文件名判定与列表一致', () => {
  it('a..b.md 列表可见且可读(缺陷形态: 子串 .. 误拒)', () => {
    const list = listReports()
    expect(list.success).toBe(true)
    expect(list.entries.some((e) => e.name === 'a..b.md')).toBe(true)
    const r = readReport('a..b.md')
    expect(r.success).toBe(true)
    expect(r.content).toContain('合法双点名')
  })

  it('真穿越仍拒(回归锚)', () => {
    expect(readReport('../secrets.md').success).toBe(false)
    expect(readReport('..').success).toBe(false)
    expect(readReport('a/../../b.md').success).toBe(false)
    expect(readReport('a\\b.md').success).toBe(false)
  })

  it('正常名照常(回归锚)', () => {
    expect(readReport('normal.md').success).toBe(true)
  })
})

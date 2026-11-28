// batch 117 — readReport 与 listReports 扩展名口径不一致
// 列表只收 .md/.json/.txt,readReport 不查扩展名 → 目录内任意其他文件
// (agent 误写的 .bin/无扩展名)可经 IPC 读出,绕过列表口径。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const tmpDir = path.join(
  fileTmpDir(),
  `reports-ext-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => {
    if (name === 'userData') return tmpDir
    throw new Error(`Unexpected path: ${name}`)
  }),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))

const { listReports, readReport } = await import('../../src/main/services/reports-service')
const { resolveAgentOutputsDir } = await import('../../src/main/services/paths')

describe('readReport — 扩展名白名单与列表同口径', () => {
  let dir: string

  beforeAll(async () => {
    dir = resolveAgentOutputsDir()
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, '正常.md'), '# 报告')
    await fsp.writeFile(path.join(dir, '杂项.bin'), 'binary-ish')
    await fsp.writeFile(path.join(dir, '无扩展名'), 'plain')
  })

  afterAll(async () => {
    try {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    vi.restoreAllMocks()
  })

  it('.bin 文件列表不含且读取拒绝(缺陷形态: 读取 success:true)', async () => {
    const list = listReports()
    expect(list.entries.some((e) => e.name === '杂项.bin')).toBe(false)
    const r = readReport('杂项.bin')
    expect(r.success).toBe(false)
  })

  it('无扩展名文件同样拒绝', () => {
    expect(readReport('无扩展名').success).toBe(false)
  })

  it('.md/.json/.txt 照常可读(回归锚)', async () => {
    expect(readReport('正常.md').success).toBe(true)
    await fsp.writeFile(path.join(dir, '数据.json'), '{}')
    await fsp.writeFile(path.join(dir, '笔记.txt'), 'x')
    expect(readReport('数据.json').success).toBe(true)
    expect(readReport('笔记.txt').success).toBe(true)
  })

  it('路径穿越仍拒绝(回归锚)', () => {
    expect(readReport('../x.md').success).toBe(false)
  })
})
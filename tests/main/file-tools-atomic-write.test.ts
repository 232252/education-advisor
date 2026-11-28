// =============================================================
// batch 186 — 文件写入类工具必须走原子写(不能先截断原文件)
//
// 缺陷:write_file / write_csv / write_excel 三个 agent 工具直接
// fsp.writeFile / XLSX.writeFile —— 这两个 API 都是"先截断目标文件再写":
//   1. 写盘失败(磁盘满/文件被占用/中途崩溃)时,教师原有的好文件已被毁,
//      只剩半份内容;
//   2. 回执是"写入失败",教师以为没动过文件,实际原文已没了;
//   3. 半份 CSV 少了行却看不出来(xlsx 则是直接打不开)。
// 契约:三个写入工具都经 atomicWrite(临时文件 + fsync + rename),失败时
// 原文件保持原样;回执只在真正写入成功后给出。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  calls: [] as Array<[string, string | Uint8Array]>,
  failNext: false,
  reset() {
    mocks.calls = []
    mocks.failNext = false
  },
}))

vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    // 记录调用并真正落盘(后续 stat/回执依赖真实文件);failNext 模拟写盘失败
    atomicWrite: async (file: string, data: string | Uint8Array) => {
      mocks.calls.push([file, data])
      if (mocks.failNext) throw new Error('ENOSPC: no space left on device')
      return actual.atomicWrite(file, data)
    },
  }
})

const { writeFileTool } = await import('../../src/main/services/file-tools')
import { writeCsvTool, writeExcelTool } from '../../src/main/services/file-tools'

const tmpRoot = path.join(
  fileTmpDir(),
  `file-tools-atomic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

beforeAll(async () => {
  await fsp.mkdir(tmpRoot, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => {
  mocks.reset()
})

describe('文件写入工具 — 原子写契约', () => {
  it('write_file 走 atomicWrite(内容原样)', async () => {
    const p = path.join(tmpRoot, 'note.md')
    await writeFileTool.execute('t1', { path: p, content: '# 周报' })
    expect(mocks.calls).toHaveLength(1)
    expect(mocks.calls[0]?.[0]).toBe(p)
    expect(mocks.calls[0]?.[1]).toBe('# 周报')
  })

  it('write_csv 走 atomicWrite(含 BOM 的 CSV 文本)', async () => {
    const p = path.join(tmpRoot, 'grades.csv')
    await writeCsvTool.execute('t2', {
      path: p,
      headers: ['姓名', '分数'],
      rows: [['张三', '88']],
    })
    expect(mocks.calls).toHaveLength(1)
    const [file, data] = mocks.calls[0] ?? []
    expect(file).toBe(p)
    expect(String(data)).toContain('\uFEFF姓名,分数')
  })

  it('write_excel 走 atomicWrite(buffer,不再是会截断的 XLSX.writeFile)', async () => {
    const p = path.join(tmpRoot, 'sheet.xlsx')
    await writeExcelTool.execute('t3', {
      path: p,
      sheets: [{ name: '成绩', headers: ['姓名', '分数'], rows: [['张三', '88']] }],
    })
    expect(mocks.calls).toHaveLength(1)
    const [file, data] = mocks.calls[0] ?? []
    expect(file).toBe(p)
    expect(Buffer.isBuffer(data) || data instanceof Uint8Array).toBe(true)
    // xlsx 是 zip 容器:标准以 PK 开头
    expect((data as Buffer).subarray(0, 2).toString()).toBe('PK')
  })

  it('原子写失败:原文件保持不变、工具抛错(不谎报成功)', async () => {
    const p = path.join(tmpRoot, 'existing.md')
    await fsp.writeFile(p, '原内容', 'utf-8')
    mocks.failNext = true

    await expect(writeFileTool.execute('t4', { path: p, content: '新内容' })).rejects.toThrow(
      /写入文件失败/,
    )
    // 关键:原文件内容仍在(如果实现退回 writeFile,这里会变成空/半份)
    expect(await fsp.readFile(p, 'utf-8')).toBe('原内容')
  })
})

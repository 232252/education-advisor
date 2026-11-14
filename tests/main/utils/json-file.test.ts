// =============================================================
// json-file 工具测试 — readJsonOr 错误可诊断性 / safeFileName 防呆
// 契约: 不存在(ENOENT)与 JSON 损坏 → fallback(既有语义);
//       权限/IO 错误 → 抛出(不得静默吞掉导致"档案看似为空")。
// =============================================================

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readJsonOr, safeFileName } from '../../../src/main/utils/json-file'

async function makeDir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'ea-json-file-'))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('safeFileName', () => {
  it('保留中文/字母数字/下划线连字符,其余归一为下划线', () => {
    expect(safeFileName('张三')).toBe('张三')
    expect(safeFileName('a/b\\c:d')).toBe('a_b_c_d')
    expect(safeFileName('student-01_A')).toBe('student-01_A')
  })

  it('空串/纯空白名抛出,而非返回空串拼出 ".json" 隐藏文件', () => {
    expect(() => safeFileName('')).toThrow('file name must be a non-empty string')
    expect(() => safeFileName('   ')).toThrow('file name must be a non-empty string')
  })

  it('非字符串输入抛出(防呆)', () => {
    expect(() => safeFileName(undefined as unknown as string)).toThrow(
      'file name must be a non-empty string',
    )
  })
})

describe('readJsonOr', () => {
  it('文件不存在 → fallback(既有语义)', async () => {
    const dir = await makeDir()
    try {
      expect(await readJsonOr(path.join(dir, 'missing.json'), { d: 1 })).toEqual({ d: 1 })
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('JSON 损坏 → fallback + 告警日志(可诊断)', async () => {
    const dir = await makeDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const p = path.join(dir, 'broken.json')
      await fsp.writeFile(p, '{not-json', 'utf-8')
      expect(await readJsonOr(p, { d: 2 })).toEqual({ d: 2 })
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('broken.json')
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('权限错误(EACCES) → 抛出而非静默 fallback', async () => {
    const dir = await makeDir()
    const err = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const readSpy = vi.spyOn(fsp, 'readFile').mockRejectedValue(err)
    try {
      await expect(readJsonOr(path.join(dir, 'locked.json'), {})).rejects.toMatchObject({
        code: 'EACCES',
      })
    } finally {
      readSpy.mockRestore()
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('目标是目录(EISDIR) → 抛出而非静默 fallback', async () => {
    const dir = await makeDir()
    try {
      await expect(readJsonOr(dir, {})).rejects.toMatchObject({ code: 'EISDIR' })
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })

  it('正常 JSON → 解析结果', async () => {
    const dir = await makeDir()
    try {
      const p = path.join(dir, 'ok.json')
      await fsp.writeFile(p, '{"a":1}', 'utf-8')
      expect(await readJsonOr(p, {})).toEqual({ a: 1 })
    } finally {
      await fsp.rm(dir, { recursive: true, force: true })
    }
  })
})

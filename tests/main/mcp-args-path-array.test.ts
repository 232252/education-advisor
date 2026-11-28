// =============================================================
// batch 48 — sanitizeMcpArgs 数组/嵌套路径参数绕过 validateFilePath
// 字符串路径参数走 validateFilePath(拒 ".." 段),但数组分支只走
// sanitizeArg(不拒 "..")→ { files: ["../secret.txt"] } 绕过路径守卫。
// 契约: 路径类参数的数组元素与嵌套对象同样走路径校验。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// 导入链触发 logger 初始化(app.getPath),需 mock electron
const tmpDir = path.join(fileTmpDir(), `mcp-args-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? tmpDir : ''),
    isPackaged: false,
  },
  BrowserWindow: class {},
}))

const { sanitizeMcpArgs } = await import('../../src/main/services/mcp-management/tools/sanitize')

describe('sanitizeMcpArgs — 数组路径参数', () => {
  it('路径类参数的数组元素含 ".." 段应拒绝', () => {
    expect(() => sanitizeMcpArgs('read_many', { files: ['../secret.txt'] })).toThrow(/路径校验失败/)
  })

  it('嵌套对象里的路径数组同样拒绝', () => {
    expect(() =>
      sanitizeMcpArgs('batch', { input: { paths: ['a/../../etc/passwd'] } }),
    ).toThrow(/路径校验失败/)
  })

  it('合法路径数组放行', () => {
    const args = { files: ['data/a.txt', 'data/b.txt'] }
    expect(sanitizeMcpArgs('read_many', args)).toBe(args)
  })

  it('非路径类参数的数组不做路径校验(仅字符串消毒)', () => {
    const args = { tags: ['../relative-tag'] }
    expect(sanitizeMcpArgs('tagger', args)).toBe(args)
  })
})
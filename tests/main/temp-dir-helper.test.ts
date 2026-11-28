// =============================================================
// batch 208 — 测试临时目录助手:建了就登记,用例结束即删
// =============================================================

import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempDir, tempDirAsync } from './helpers/temp-dir'

const made: string[] = []

describe('tempDir 助手', () => {
  it('同步与异步都建出以指定前缀开头的目录', async () => {
    const a = tempDir('ea-helper-sync')
    const b = await tempDirAsync('ea-helper-async_')
    made.push(a, b)
    expect(existsSync(a)).toBe(true)
    expect(a.startsWith(join(tmpdir(), 'ea-helper-sync-'))).toBe(true)
    // 已经带分隔符的前缀原样使用
    expect(b.startsWith(join(tmpdir(), 'ea-helper-async_'))).toBe(true)
  })

  it('上一个用例建的目录已经被删掉', () => {
    expect(made.filter((dir) => existsSync(dir))).toEqual([])
    made.push(tempDir('ea-helper-second-'))
  })

  it('每个用例结束都清理一次', () => {
    expect(made.filter((dir) => existsSync(dir))).toEqual([])
  })
})

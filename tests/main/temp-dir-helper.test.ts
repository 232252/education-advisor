// =============================================================
// batch 208 — 测试临时目录助手:建了就登记,用例结束即删
// batch 211 — 加 scope: 'file':整组共用、或 import 阶段就被用到的目录,文件跑完再删
// =============================================================

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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

describe('scope: file(在 describe 顶层建、多个用例共用)', () => {
  // 收集阶段就建好,相当于「import 阶段就被用到」的目录
  const shared = tempDir('ea-helper-shared-', { scope: 'file' })
  let asyncShared = ''
  let perTest = ''

  it('第一个用例:两个 file 作用域的目录都建出来,往里写文件;再建一个默认作用域的作对照', async () => {
    asyncShared = await tempDirAsync('ea-helper-shared-async-', { scope: 'file' })
    perTest = tempDir('ea-helper-contrast-')
    writeFileSync(join(shared, 'a.txt'), 'x')
    writeFileSync(join(asyncShared, 'b.txt'), 'y')
    expect(existsSync(join(shared, 'a.txt'))).toBe(true)
  })

  it('之后的用例里它们还在、文件也在 —— 默认作用域的那个已经没了', () => {
    expect(existsSync(join(shared, 'a.txt'))).toBe(true)
    expect(readFileSync(join(shared, 'a.txt'), 'utf8')).toBe('x')
    expect(existsSync(join(asyncShared, 'b.txt'))).toBe(true)
    expect(existsSync(perTest)).toBe(false)
  })
})

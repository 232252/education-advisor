// =============================================================
// 测试用临时目录 — 建了就登记,到点统一删除。
//
// 背景(batch208):全仓 63 个测试文件直接 mkdtemp,清理各写各的,实测有 14 个每跑一轮
// 就留下目录(逐个文件跑、对比系统临时目录前后得出的;静态看「有没有 rm 调用」不准,
// 有的文件有删除调用却只删了一部分)——本机攒了六千多个,只等系统清理。
// 各文件各写一套 afterEach 也容易漏。
//
// 用法:
//   import { tempDir } from '<rel>/helpers/temp-dir'
//   const dir = tempDir('ea-thing-')                        // 默认:当前用例结束后删
//   const dir = await tempDirAsync('ea-thing-')
//   const shared = tempDir('ea-suite-', { scope: 'file' })   // 整个测试文件跑完再删
//   //  在 describe 顶层建、多个用例共用,或在 import 阶段(mock 的 getPath)就被用到的目录,
//   //  必须用 'file':默认作用域的目录在第一个用例结束后就没了。
// 直接调用 mkdtemp 的测试文件由 tests/main/test-temp-dir-hygiene.test.ts 盘点。
// =============================================================

import { mkdtempSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach } from 'vitest'

export type TempDirScope = 'test' | 'file'

/** 本测试文件里建过的目录,按「何时删」分两份;vitest 按文件隔离模块,所以每个文件各有一份。 */
const perTest: string[] = []
const perFile: string[] = []

function withSeparator(prefix: string): string {
  return /[-_]$/.test(prefix) ? prefix : `${prefix}-`
}

/** 建一个临时目录,名字以 prefix 开头;默认当前用例结束后删,`scope: 'file'` 则整个文件跑完再删。 */
export function tempDir(prefix: string, { scope = 'test' }: { scope?: TempDirScope } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), withSeparator(prefix)))
  ;(scope === 'file' ? perFile : perTest).push(dir)
  return dir
}

/** tempDir 的异步版。 */
export async function tempDirAsync(prefix: string, { scope = 'test' }: { scope?: TempDirScope } = {}): Promise<string> {
  const dir = await fsp.mkdtemp(join(tmpdir(), withSeparator(prefix)))
  ;(scope === 'file' ? perFile : perTest).push(dir)
  return dir
}

async function removeAll(dirs: string[]): Promise<void> {
  // 全部试完再报错:一个目录删不掉不该连累其余的留下
  const pending = dirs.splice(0)
  const results = await Promise.allSettled(
    pending.map((dir) => fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  )
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failure) throw failure.reason
}

afterEach(() => removeAll(perTest))
afterAll(() => removeAll(perFile))

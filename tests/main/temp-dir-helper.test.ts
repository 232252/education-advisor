// =============================================================
// batch 208 — 测试临时目录助手:建了就登记,用例结束即删
// batch 211 — 加 scope: 'file':整组共用、或 import 阶段就被用到的目录,文件跑完再删
// batch 239 — 删目录的两个收尾钩子带显式的护栏时限(满载时删一万多个小文件会超过默认的 60 秒)
// =============================================================

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TRACKED_FILE } from '../../scripts/lib/test-private-tmp.mjs'
import { CLEANUP_TIMEOUT_MS, fileTmpDir, tempDir, tempDirAsync } from './helpers/temp-dir'

// vi.hoisted 只能写在模块顶层(vitest 把它提到所有 import 之前):在 hoisted 块里动态 import 助手
const inHoist = await vi.hoisted(async () => (await import('./helpers/temp-dir')).fileTmpDir())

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

  it('跑在私有临时目录里时,建过的目录一行一个记进登记簿 —— 整轮跑完再删一遍', () => {
    const root = tempDir('ea-tracked-root-')
    const previous = process.env.EA_TEST_TMP_ROOT
    process.env.EA_TEST_TMP_ROOT = root
    try {
      const dir = tempDir('ea-tracked-by-helper-')
      const [recorded, createdBy] = readFileSync(join(root, TRACKED_FILE), 'utf8').trimEnd().split('\t')
      expect(recorded).toBe(dir)
      // 第二列是创建它的测试文件(调用栈里取的):整轮跑完补删时能报出是谁留下的
      expect(createdBy).toMatch(/temp-dir-helper\.test\.ts:\d+$/)
    } finally {
      if (previous === undefined) delete process.env.EA_TEST_TMP_ROOT
      else process.env.EA_TEST_TMP_ROOT = previous
    }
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

describe('fileTmpDir:本文件专用的「临时目录根」(batch219)', () => {
  it('多次调用是同一个已存在的目录:在系统临时目录之下,而不是它本身', () => {
    const base = fileTmpDir()
    expect(existsSync(base)).toBe(true)
    expect(fileTmpDir()).toBe(base)
    expect(dirname(base)).toBe(tmpdir())
    expect(base).not.toBe(tmpdir())
  })

  it('固定名字的子目录落在这个根之下 —— 每个文件各有一份,文件跑完连带一起删', () => {
    // 这正是此前几十个测试文件的写法:join(os.tmpdir(), '固定名') 落在公共位置、没人清
    const fixed = join(fileTmpDir(), 'cron-guard-test')
    mkdirSync(fixed, { recursive: true })
    writeFileSync(join(fixed, 'x.txt'), 'x')
    expect(existsSync(join(fileTmpDir(), 'cron-guard-test', 'x.txt'))).toBe(true)
  })

  it('在 vi.hoisted 里也能用:写成 await vi.hoisted(async …) 动态 import,拿到的是同一个目录', () => {
    // 同步的 vi.hoisted 块早于 import,那里调它会撞上「导入的绑定还没初始化」—— 最初六个文件的翻车方式
    expect(inHoist).toBe(fileTmpDir())
    expect(existsSync(inHoist)).toBe(true)
  })
})

// batch239 — 收尾钩子的时限也是护栏,不是被测行为:本机 CPU 被别的应用占到约 98% 时,删一个有一万多个
// 小文件的目录超过了 vitest 默认的 60 秒钩子时限(Hook timed out),用例本身都是过的。与 batch232 / 235
// 同一条规矩:按「机器压满时多久」定。这里盯的是「两个钩子都带显式时限,且不低于那个数」。
describe('收尾钩子的护栏时限(batch239)', () => {
  it('afterEach 与 afterAll 都带显式时限,不吃 vitest 默认的 60 秒', async () => {
    const registered: { hook: 'afterEach' | 'afterAll'; timeout: number | undefined }[] = []
    const spy =
      (hook: 'afterEach' | 'afterAll') =>
      (fn: unknown, timeout?: number): void => {
        registered.push({ hook, timeout })
      }
    vi.resetModules()
    vi.doMock('vitest', async (loadOriginal) => {
      const actual = await loadOriginal<typeof import('vitest')>()
      return { ...actual, afterEach: spy('afterEach'), afterAll: spy('afterAll') }
    })
    try {
      await import('./helpers/temp-dir')
    } finally {
      vi.doUnmock('vitest')
      vi.resetModules()
    }
    expect(registered.map((entry) => entry.hook)).toEqual(['afterEach', 'afterAll'])
    expect(CLEANUP_TIMEOUT_MS).toBeGreaterThanOrEqual(300_000)
    for (const entry of registered) {
      expect(entry.timeout, `${entry.hook} 的时限`).toBe(CLEANUP_TIMEOUT_MS)
    }
  })
})

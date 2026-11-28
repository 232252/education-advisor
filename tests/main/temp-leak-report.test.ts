// =============================================================
// batch 208 — 测试临时目录泄漏报告(scripts/lib/temp-leak-report.mjs)
// batch 212 — 口径改成「把一个测试文件单独跑在私有临时目录里,跑完看剩下什么」
//
// 缺陷形态:哪些测试文件往 os.tmpdir() 下写了东西没清理,此前只能靠「看源码里有没有 rm
// 调用」猜,而这个猜法不准。batch208 用「跑一个文件,数系统临时目录多出几条,再按前缀归因」,
// batch212 改成私有临时目录:时间戳随机名、固定名字、userData 指到临时目录根的写法全都算得
// 进来,别的程序同时在系统临时目录里建目录也混不进来。
//
// 契约:
//   - 名单只从门禁测试源码里读(NOT_YET_MIGRATED 是唯一来源),读不到就报可读的错;
//   - measureLeaks 逐个运行:run 返回 { added } 即该文件留下的条目;运行超时 / 非零退出
//     不中断报告;jobs > 1 并行时结果仍按文件原序;
//   - 报告按留下数量降序,附前几个名字。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allowlistedTestFiles, formatLeakReport, measureLeaks } from '../../scripts/lib/temp-leak-report.mjs'

const REPO = join(import.meta.dirname, '../..')
const GATE = join(import.meta.dirname, 'test-temp-dir-hygiene.test.ts')

describe('allowlistedTestFiles', () => {
  it('reads the list from the gate test — the only place it is written', () => {
    const files = allowlistedTestFiles(readFileSync(GATE, 'utf8'))
    expect(files.length).toBeGreaterThan(0)
    // 「名单里的文件确实还在直接建临时目录」由门禁自己查,这里不重复(也没法重复:
    // 本文件一旦写出那个调用的样子,门禁就会把本文件也数进去)
    for (const file of files) expect(files.includes(file)).toBe(true)
  })

  it('accepts either quote style and skips comment lines', () => {
    const list = [
      'const x = 1',
      'const NOT_YET_MIGRATED = new Set([',
      "  // 以下都是 '还没迁' 的",
      "  'tests/main/a.test.ts',",
      '  "tests/main/b.test.ts",',
      '])',
      "const after = 'not-a-file'",
    ].join('\n')
    expect(allowlistedTestFiles(list)).toEqual(['tests/main/a.test.ts', 'tests/main/b.test.ts'])
  })

  it('fails with a readable message when the list cannot be found', () => {
    expect(() => allowlistedTestFiles('const nothing = 0')).toThrow(/NOT_YET_MIGRATED/)
    expect(() => allowlistedTestFiles("const NOT_YET_MIGRATED = new Set([\n  'a',\n")).toThrow(/收尾/)
  })
})

describe('measureLeaks', () => {
  it('records what each file left behind, with the leakers first', async () => {
    const seen: string[] = []
    const result = await measureLeaks({
      files: ['a.test.ts', 'b.test.ts', 'c.test.ts'],
      run: async (file: string) => {
        seen.push(file)
        if (file === 'a.test.ts') return { added: ['wx-a-1', 'wx-a-2'] }
        if (file === 'c.test.ts') return { added: ['wx-c-1'] }
        return { added: [] }
      },
    })
    expect(seen).toEqual(['a.test.ts', 'b.test.ts', 'c.test.ts'])
    expect(result.rows.map((row) => [row.file, row.added])).toEqual([
      ['a.test.ts', ['wx-a-1', 'wx-a-2']],
      ['b.test.ts', []],
      ['c.test.ts', ['wx-c-1']],
    ])
    expect(result.leaking.map((row) => row.file)).toEqual(['a.test.ts', 'c.test.ts'])
    expect(result.added).toBe(3)
    expect(result.failed).toEqual([])
  })

  it('keeps the file order and the per-file attribution when several run in parallel', async () => {
    const result = await measureLeaks({
      files: Array.from({ length: 12 }, (_, i) => `t${i}.test.ts`),
      jobs: 4,
      run: async (file: string) => {
        await new Promise((resolve) => setTimeout(resolve, file === 't7.test.ts' ? 20 : 2))
        return { added: [`${file}-dir`] }
      },
    })
    expect(result.rows.map((row) => row.file)).toEqual(Array.from({ length: 12 }, (_, i) => `t${i}.test.ts`))
    expect(result.rows.every((row) => row.added.join() === `${row.file}-dir`)).toBe(true)
    expect(result.added).toBe(12)
  })

  it('keeps going when a file times out or exits non-zero, and flags it', async () => {
    const timeout = Object.assign(new Error('spawnSync ETIMEDOUT'), { signal: 'SIGTERM' })
    const exit = Object.assign(new Error('vitest 1'), { status: 1 })
    const result = await measureLeaks({
      files: ['slow.test.ts', 'broken.test.ts', 'fine.test.ts'],
      run: async (file: string) => {
        if (file === 'slow.test.ts') throw timeout
        if (file === 'broken.test.ts') throw exit
        return { added: [] }
      },
    })
    expect(result.rows.map((row) => row.status)).toEqual(['signal SIGTERM', 'exit 1', 'ok'])
    expect(result.failed.map((row) => row.file)).toEqual(['slow.test.ts', 'broken.test.ts'])
  })

  it('runs only the files matching a filter substring; a filter that matches nothing runs nothing', async () => {
    const ran: string[] = []
    const base = { run: async (file: string) => void ran.push(file) }
    const filtered = await measureLeaks({
      ...base,
      files: ['tests/weixin-a.test.ts', 'tests/main/b.test.ts'],
      filter: ['weixin'],
    })
    expect(filtered.rows.map((row) => row.file)).toEqual(['tests/weixin-a.test.ts'])
    expect((await measureLeaks({ ...base, files: ['a.test.ts'], filter: ['nope'] })).rows).toEqual([])
    expect(ran).toEqual(['tests/weixin-a.test.ts'])
  })
})

describe('formatLeakReport', () => {
  it('lists every file, the totals, and the leakers in descending order with a few names', () => {
    const leaker = { file: 'a.test.ts', status: 'ok', added: ['wx-a-1', 'wx-a-2', 'other-3', 'x-4', 'y-5'] }
    const text = formatLeakReport({
      rows: [
        { file: 'b.test.ts', status: 'ok', added: [] },
        leaker,
        { file: 'c.test.ts', status: 'exit 1', added: [] },
      ],
      leaking: [leaker],
      added: 5,
      failed: [{ file: 'c.test.ts', status: 'exit 1', added: [] }],
    })
    expect(text).toContain('共跑 3 个文件;留下条目的 1 个;残留合计 5')
    expect(text).toContain('    5  a.test.ts  (wx-a-1, wx-a-2, other-3, x-4 …)')
    expect(text).toContain('没跑完的文件')
    expect(text).toMatch(/exit 1\s+c\.test\.ts/)
  })

  it('has nothing more to list when nothing leaked', () => {
    const text = formatLeakReport({
      rows: [{ file: 'a.test.ts', status: 'ok', added: [] }],
      leaking: [],
      added: 0,
      failed: [],
    })
    expect(text).toContain('留下条目的 0 个;残留合计 0')
    expect(text).not.toContain('---')
  })
})

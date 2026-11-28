// =============================================================
// batch 208 — 测试临时目录泄漏报告(scripts/lib/temp-leak-report.mjs)
//
// 缺陷形态:哪些测试文件在系统临时目录留目录,此前只能靠「看源码里有没有 rm 调用」猜,
// 而这个猜法不准 —— 有的文件有删除调用却只删了一部分。实测口径是「跑一个文件,
// 数临时目录多出几条」,本库把这套口径做成可复用、可测的实现。
// 系统临时目录是全机器共用的,所以只数「名字以该文件传给 mkdtemp 的前缀开头」的目录。
//
// 契约:
//   - 名单只从门禁测试源码里读(NOT_YET_MIGRATED 是唯一来源),读不到就报可读的错;
//   - 每个文件运行前后的目录差集里,属于它前缀的记在它名下;前缀认不出就数全部新目录并标明;
//   - 运行超时 / 非零退出不中断报告;
//   - 报告按留下数量降序,附实际留下的前缀。
//
// 注意:本文件不能直接写出那个建目录调用的样子(门禁按文本查测试源码),
// 所以下面的夹具用 {M} 占位、运行时拼出来。
// =============================================================

import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  allowlistedTestFiles,
  formatLeakReport,
  measureLeaks,
  tempPrefixes,
} from '../../scripts/lib/temp-leak-report.mjs'
import { tempDir } from './helpers/temp-dir'

const REPO = join(import.meta.dirname, '../..')
const GATE = join(import.meta.dirname, 'test-temp-dir-hygiene.test.ts')
/** 把夹具里的 {M} 换成那个调用的名字 */
const sourceOf = (fixture: string): string => fixture.replaceAll('{M}', ['mkd', 'temp'].join(''))

describe('allowlistedTestFiles', () => {
  it('reads the list from the gate test — the only place it is written', () => {
    const files = allowlistedTestFiles(readFileSync(GATE, 'utf8'))
    expect(files.length).toBeGreaterThan(0)
    // 「名单里的文件确实还在直接建临时目录」由门禁自己查,这里不重复(也没法重复:
    // 本文件一旦写出那个调用的样子,门禁就会把本文件也数进去)
    for (const file of files) expect(existsSync(join(REPO, file)), file).toBe(true)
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

describe('tempPrefixes', () => {
  it('extracts the prefix each call passes: plain, joined, template, and a const in the same file', () => {
    const source = sourceOf(
      [
        "const a = await fsp.{M}(path.join(os.tmpdir(), 'ea-img-'))",
        'const b = {M}Sync(join(tmpdir(), `eaa-${kind}-`))',
        'const c = {M}Sync(join(tmpdir(), PREFIX))',
        "const PREFIX = 'dt-attach-'",
        "const note = 'after the calls, not a prefix'",
      ].join('\n'),
    )
    expect(tempPrefixes(source)).toEqual(new Set(['ea-img-', 'eaa-', 'dt-attach-']))
  })

  it('returns null when a prefix cannot be known from the source, or when there is no such call', () => {
    expect(tempPrefixes(sourceOf('{M}Sync(join(tmpdir(), prefixFor(kind)))'))).toBeNull()
    expect(tempPrefixes('const noCalls = 1')).toBeNull()
  })
})

/** 一个假的「系统临时目录」:run 在里面建目录,listDirs 把它列出来。 */
function fakeWorld() {
  const root = tempDir('ea-leak-report-')
  return {
    listDirs: () => readdirSync(root),
    leave: (name: string) => mkdirSync(join(root, name)),
  }
}

describe('measureLeaks', () => {
  it('attributes the entries that appeared during a run to the file that ran, one file at a time', () => {
    const { listDirs, leave } = fakeWorld()
    const ran: string[] = []
    const result = measureLeaks({
      files: ['a.test.ts', 'b.test.ts', 'c.test.ts'],
      listDirs,
      run: (file: string) => {
        ran.push(file)
        if (file === 'a.test.ts') {
          leave('wx-a-111111')
          leave('wx-a-222222')
        }
        if (file === 'c.test.ts') leave('wx-c-333333')
      },
    })
    expect(ran).toEqual(['a.test.ts', 'b.test.ts', 'c.test.ts'])
    expect(result.rows.map((row) => [row.file, row.added])).toEqual([
      ['a.test.ts', ['wx-a-111111', 'wx-a-222222']],
      ['b.test.ts', []],
      ['c.test.ts', ['wx-c-333333']],
    ])
    // 留得多的排前面
    expect(result.leaking.map((row) => row.file)).toEqual(['a.test.ts', 'c.test.ts'])
    expect(result.added).toBe(3)
    expect(result.failed).toEqual([])
    // 没给源码就无从取前缀:全部按「认不出」标记,数字里可能混着别的程序建的目录
    expect(result.unscoped.map((row) => row.file)).toEqual(['a.test.ts', 'b.test.ts', 'c.test.ts'])
  })

  it('counts only entries with the file’s own prefixes — another program writing to temp is not its leak', () => {
    const { listDirs, leave } = fakeWorld()
    const sources: Record<string, string> = {
      'wx.test.ts': sourceOf("const dir = {M}Sync(join(tmpdir(), 'wx-'))"),
      'other.test.ts': sourceOf("const dir = {M}Sync(join(tmpdir(), prefixFor(kind)))"),
    }
    let clock = 0
    const result = measureLeaks({
      files: ['wx.test.ts', 'other.test.ts'],
      listDirs,
      readSource: (file: string) => sources[file],
      run: (file: string) => {
        // 另一个项目的测试同时在跑:每次都往临时目录建一个 other-app-ctx- 目录
        leave(`other-app-ctx-${++clock}`)
        if (file === 'wx.test.ts') leave('wx-abc123')
        if (file === 'other.test.ts') leave('dt-xyz789')
      },
    })
    const byFile = Object.fromEntries(result.rows.map((row) => [row.file, row.added.toSorted()]))
    expect(byFile).toEqual({
      'wx.test.ts': ['wx-abc123'],
      'other.test.ts': ['dt-xyz789', 'other-app-ctx-2'],
    })
    expect(result.unscoped.map((row) => row.file)).toEqual(['other.test.ts'])
  })

  it('keeps going when a file times out or exits non-zero, and flags it', () => {
    const { listDirs } = fakeWorld()
    const timeout = Object.assign(new Error('spawnSync ETIMEDOUT'), { signal: 'SIGTERM' })
    const exit = Object.assign(new Error('vitest 1'), { status: 1 })
    const result = measureLeaks({
      files: ['slow.test.ts', 'broken.test.ts', 'fine.test.ts'],
      listDirs,
      run: (file: string) => {
        if (file === 'slow.test.ts') throw timeout
        if (file === 'broken.test.ts') throw exit
      },
    })
    expect(result.rows.map((row) => row.status)).toEqual(['signal SIGTERM', 'exit 1', 'ok'])
    expect(result.failed.map((row) => row.file)).toEqual(['slow.test.ts', 'broken.test.ts'])
  })

  it('runs only the files matching a filter substring; a filter that matches nothing runs nothing', () => {
    const { listDirs } = fakeWorld()
    const ran: string[] = []
    const base = { listDirs, run: (file: string) => void ran.push(file) }
    const filtered = measureLeaks({
      ...base,
      files: ['tests/weixin-a.test.ts', 'tests/main/b.test.ts'],
      filter: ['weixin'],
    })
    expect(filtered.rows.map((row) => row.file)).toEqual(['tests/weixin-a.test.ts'])
    expect(measureLeaks({ ...base, files: ['a.test.ts'], filter: ['nope'] }).rows).toEqual([])
    expect(ran).toEqual(['tests/weixin-a.test.ts'])
  })
})

describe('formatLeakReport', () => {
  it('lists every file, the totals, the leakers in descending order with their prefixes, and the failures', () => {
    const leaker = { file: 'a.test.ts', status: 'ok', prefixes: new Set(['wx-a-', 'other-']), added: ['wx-a-1', 'wx-a-2', 'other-3'] }
    const text = formatLeakReport({
      rows: [
        { file: 'b.test.ts', status: 'ok', prefixes: new Set(['b-']), added: [] },
        leaker,
        { file: 'c.test.ts', status: 'exit 1', prefixes: null, added: ['wx-c-4'] },
      ],
      leaking: [leaker],
      added: 4,
      failed: [{ file: 'c.test.ts', status: 'exit 1', prefixes: null, added: ['wx-c-4'] }],
      unscoped: [{ file: 'c.test.ts', status: 'exit 1', prefixes: null, added: ['wx-c-4'] }],
    })
    expect(text).toContain('共跑 3 个文件;留下目录的 1 个;多出目录合计 4')
    expect(text).toContain('    3  a.test.ts  (wx-a-, other-)')
    expect(text).toContain('认不出前缀的文件')
    expect(text).toMatch(/exit 1\s+c\.test\.ts  \[认不出前缀/)
    expect(text).toContain('没跑完的文件')
  })

  it('has nothing more to list when nothing leaked', () => {
    const text = formatLeakReport({
      rows: [{ file: 'a.test.ts', status: 'ok', prefixes: new Set(['a-']), added: [] }],
      leaking: [],
      added: 0,
      failed: [],
      unscoped: [],
    })
    expect(text).toContain('留下目录的 0 个;多出目录合计 0')
    expect(text).not.toContain('---')
  })
})

// =============================================================
// batch 212 — 用私有的临时目录跑测试(scripts/lib/test-private-tmp.mjs)
//
// 缺陷形态:batch208 / 211 清掉了直接 mkdtemp 的那一类,但还有 202 个测试文件不走 mkdtemp:
// electron 的 mock 把 userData 指到 os.tmpdir()、或用「时间戳 + 随机数」拼目录名、或用固定
// 名字的目录,全都不清理 —— 每跑一轮全量往系统临时目录留二十多个目录,固定名字的还让两轮
// 测试之间隔着上一轮留下的文件。修法是从根上断:跑测试时把 TEMP / TMP / TMPDIR 指到私有目录。
//
// 契约:
//   - 私有目录默认是 <系统临时目录>/ea-t<pid>,调用方指定 EA_TEST_TMP_ROOT 时就用它;
//   - 子进程环境三个变量都指过去,且不留大小写变体(Windows 下会撞名);
//   - 跑完数私有目录顶层条目,超过预算判失败并给出下一步;
//   - 早先崩溃留下的私有目录按名字 + 修改时间清,不动正在跑的那一轮。
//
// 注意:本文件不能直接写出 mkdtemp(…) 的样子(门禁按文本查测试源码),用 {M} 占位。
// =============================================================

import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  LEAK_BUDGET,
  childEnv,
  judge,
  leftovers,
  privateTmpRoot,
  sweepStale,
} from '../../scripts/lib/test-private-tmp.mjs'
import { tempDir } from './helpers/temp-dir'

describe('privateTmpRoot', () => {
  it('is <tmpdir>/ea-t<pid> by default, and whatever the caller pinned otherwise', () => {
    expect(privateTmpRoot({}, '/tmp', 4242)).toBe(join('/tmp', 'ea-t4242'))
    expect(privateTmpRoot({ EA_TEST_TMP_ROOT: '/elsewhere/leak-3' }, '/tmp', 4242)).toBe('/elsewhere/leak-3')
  })
})

describe('childEnv', () => {
  it('points TEMP, TMP and TMPDIR at the private root and keeps everything else', () => {
    const env = childEnv({ PATH: '/bin', HOME: '/home/t', TEMP: '/real', TMP: '/real' }, '/private')
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/t', TEMP: '/private', TMP: '/private', TMPDIR: '/private', EA_TEST_TMP_ROOT: '/private' })
  })

  it('drops case variants — on Windows Temp/tmp would collide with TEMP/TMP', () => {
    const env = childEnv({ Temp: '/real', tmp: '/real', TmPdIr: '/real', Path: '/bin' }, '/private')
    const names = Object.keys(env)
    expect(names.filter((name) => ['Temp', 'tmp', 'TmPdIr'].includes(name))).toEqual([])
    expect(names.filter((name) => ['TEMP', 'TMP', 'TMPDIR'].includes(name))).toHaveLength(3)
    expect(env.Path).toBe('/bin')
  })
})

describe('leftovers', () => {
  it('lists the top-level entries of the private root, sorted; a missing root is empty', () => {
    const root = tempDir('ea-private-tmp-')
    mkdirSync(join(root, 'b-dir'))
    writeFileSync(join(root, 'a.txt'), 'x')
    expect(leftovers(root)).toEqual(['a.txt', 'b-dir'])
    expect(leftovers(join(root, 'missing'))).toEqual([])
  })
})

describe('judge', () => {
  it('passes at or under the budget and says what to do above it', () => {
    expect(judge(LEAK_BUDGET, LEAK_BUDGET).ok).toBe(true)
    const over = judge(LEAK_BUDGET + 1, LEAK_BUDGET)
    expect(over.ok).toBe(false)
    expect(over.text).toContain(`${LEAK_BUDGET + 1} 个条目`)
    expect(over.text).toContain('tests/main/helpers/temp-dir.ts')
    expect(over.text).toContain('LEAK_BUDGET')
  })

  it('the budget leaves headroom over what a full run leaves today, so timing jitter cannot trip it', () => {
    // 2026-11-29 Windows 上一轮全量实测留下 51 个条目;预算要明显高于它
    expect(LEAK_BUDGET).toBeGreaterThanOrEqual(75)
  })
})

describe('sweepStale', () => {
  it('removes private roots that are old enough and leaves fresh ones and other names', () => {
    const base = tempDir('ea-sweep-')
    const old = join(base, 'ea-t111')
    const oldReport = join(base, 'ea-leak-222-7')
    const fresh = join(base, 'ea-t333')
    const freshReport = join(base, 'ea-leak-444-1')
    const other = join(base, 'someone-else')
    for (const dir of [old, oldReport, fresh, freshReport, other]) mkdirSync(dir)
    const now = 1_000_000
    const age = 60_000
    const mtimes = { [old]: 0, [oldReport]: 0, [fresh]: now - 1, [freshReport]: now - 1, [other]: 0 }
    const stat = (dir) => ({ mtimeMs: mtimes[dir] ?? 0 })
    const removed: string[] = []
    const remove = (dir: string) => {
      removed.push(dir)
      rmSync(dir, { recursive: true, force: true })
    }
    const swept = sweepStale(base, now, { maxAgeMs: age, stat, remove })
    expect(swept).toBe(2)
    expect(removed.toSorted()).toEqual([old, oldReport].sort())
    expect(readdirSync(base).sort()).toEqual(['ea-leak-444-1', 'ea-t333', 'someone-else'])
  })

  it('keeps going when a directory cannot be removed', () => {
    const base = tempDir('ea-sweep-')
    mkdirSync(join(base, 'ea-t1'))
    mkdirSync(join(base, 'ea-t2'))
    const stat = () => ({ mtimeMs: 0 })
    const remove = (dir) => {
      if (dir.endsWith('ea-t1')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    }
    expect(sweepStale(base, 1_000_000, { maxAgeMs: 10, stat, remove })).toBe(1)
  })
})

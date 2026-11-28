// =============================================================
// batch 212 — 用私有的临时目录跑测试(scripts/lib/test-private-tmp.mjs)
//
// 缺陷形态:batch208 / 211 清掉了直接 mkdtemp 的那一类,但还有 202 个测试文件不走 mkdtemp:
// electron 的 mock 把 userData 指到 os.tmpdir()、或用「时间戳 + 随机数」拼目录名、或用固定
// 名字的目录,全都不清理 —— 每跑一轮全量往系统临时目录留二十多个目录,固定名字的还让两轮
// 测试之间隔着上一轮留下的文件。修法是从根上断:跑测试时把系统临时目录指到私有目录。
//
// 契约:
//   - 私有目录默认是 <系统临时目录>/ea-t<pid>,调用方指定 EA_TEST_TMP_ROOT 时就用它;
//   - 子进程环境里只改这个平台上 os.tmpdir() 真正读的变量(Windows:TEMP / TMP;其余:TMPDIR),
//     Windows 下不留大小写变体(会撞名)—— 其余变量原样保留,环境要像真实环境;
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
  it('on Windows points TEMP and TMP at the private root and keeps everything else', () => {
    const env = childEnv({ PATH: '/bin', HOME: '/home/t', TEMP: '/real', TMP: '/real' }, '/private', 'win32')
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/t', TEMP: '/private', TMP: '/private', EA_TEST_TMP_ROOT: '/private' })
  })

  it('drops Windows case variants — Temp/tmp would collide with TEMP/TMP', () => {
    const env = childEnv({ Temp: '/real', tmp: '/real', Path: '/bin' }, '/private', 'win32')
    expect(env).toEqual({ Path: '/bin', TEMP: '/private', TMP: '/private', EA_TEST_TMP_ROOT: '/private' })
  })

  it('on macOS / Linux swaps only TMPDIR, the one os.tmpdir() reads — TEMP / TMP stay as they were', () => {
    // macOS 的系统临时目录在 /var/folders 下。把 TEMP / TMP 也指过去,「读 TEMP 的代码」就会落进
    // exportLog 拦掉的 /var —— 四个日志导出用例在 macOS 的 CI 上就这么红过(batch215)。
    const env = childEnv({ PATH: '/bin', HOME: '/home/t', TMPDIR: '/real' }, '/private', 'darwin')
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/t', TMPDIR: '/private', EA_TEST_TMP_ROOT: '/private' })
    expect(childEnv({ TEMP: '/set-by-someone' }, '/private', 'linux')).toEqual({
      TEMP: '/set-by-someone',
      TMPDIR: '/private',
      EA_TEST_TMP_ROOT: '/private',
    })
  })

  it('defaults to the platform it runs on', () => {
    // 看值而不是看名字:POSIX 上 TEMP / TMP 原样保留(还是 '/real'),只有 TMPDIR 被指到私有目录
    const env = childEnv({ TEMP: '/real', TMP: '/real', TMPDIR: '/real' }, '/private')
    const atRoot = Object.keys(env)
      .filter((name) => env[name] === '/private')
      .sort()
    expect(atRoot).toEqual(process.platform === 'win32' ? ['EA_TEST_TMP_ROOT', 'TEMP', 'TMP'] : ['EA_TEST_TMP_ROOT', 'TMPDIR'])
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

  it('the budget sits just above what a full run leaves today — room for timing jitter, and it may only go down', () => {
    // 2026-11-29 batch216 之后一轮全量的实测:Windows 50、macOS 42、Linux 38。
    // 下限 = 最高那个平台再留约三成余量;上限 = 当前预算,再迁一批测试就把两个数一起往下调。
    const highestPlatform = 50
    expect(LEAK_BUDGET).toBeGreaterThanOrEqual(Math.ceil(highestPlatform * 1.3))
    expect(LEAK_BUDGET).toBeLessThanOrEqual(70)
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

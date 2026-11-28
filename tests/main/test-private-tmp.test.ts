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

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  LEAK_BUDGET,
  NATIVE_CACHE_NAME,
  TRACKED_FILE,
  childEnv,
  finishRoot,
  judge,
  leftovers,
  privateTmpRoot,
  recordTrackedDir,
  sweepStale,
  sweepTracked,
} from '../../scripts/lib/test-private-tmp.mjs'
import { tempDir } from './helpers/temp-dir'

describe('登记簿:助手建过的目录,整轮跑完再删一遍', () => {
  it('建过的目录一行一个记在私有目录里;补删只报当时还在的,并且删掉登记簿本身', () => {
    const root = tempDir('ea-tracked-root-')
    const late = join(root, 'ea-late-') // 收尾之后又被写回来的(被测代码里挂着的定时器)
    const gone = join(root, 'ea-gone-') // 收尾时已经删掉了
    const outside = tempDir('ea-tracked-outside-') // 登记簿里混进了私有目录之外的路径:不碰
    const by = 'tests/main/some.test.ts:12' // 谁建的(调用栈里的测试文件)
    mkdirSync(late)
    writeFileSync(join(late, 'settings.json'), '{}')
    recordTrackedDir(root, late, by)
    recordTrackedDir(root, gone)
    recordTrackedDir(root, outside)
    expect(readFileSync(join(root, TRACKED_FILE), 'utf8')).toBe(`${late}\t${by}\n${gone}\n${outside}\n`)
    // 数残留时不把登记簿自己算进去
    expect(leftovers(root)).not.toContain(TRACKED_FILE)
    // 报出来的名字带上里面的条目与创建它的测试文件:好认出是哪个文件收尾没收干净
    expect(sweepTracked(root)).toEqual([`${basename(late)}(settings.json) ← ${by}`])
    expect(existsSync(late)).toBe(false)
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(join(root, TRACKED_FILE))).toBe(false)
    // 登记簿没了再跑一遍:什么都不发生
    expect(sweepTracked(root)).toEqual([])
  })

  it('没有私有目录(直接 npx vitest run)就不记', () => {
    const dir = tempDir('ea-tracked-noroot-')
    expect(() => recordTrackedDir(undefined, dir)).not.toThrow()
    expect(existsSync(join(dir, TRACKED_FILE))).toBe(false)
  })

  it('finishRoot:先按登记簿补删,再数残留', () => {
    const root = tempDir('ea-tracked-root-')
    mkdirSync(join(root, 'ea-late-'))
    recordTrackedDir(root, join(root, 'ea-late-'))
    mkdirSync(join(root, 'ea-stray-'))
    expect(finishRoot(root)).toEqual({ swept: ['ea-late-'], left: ['ea-stray-'] })
    expect(existsSync(join(root, 'ea-late-'))).toBe(false)
  })
})

describe('privateTmpRoot', () => {
  it('is <tmpdir>/ea-t<pid> by default, and whatever the caller pinned otherwise', () => {
    expect(privateTmpRoot({}, '/tmp', 4242)).toBe(join('/tmp', 'ea-t4242'))
    expect(privateTmpRoot({ EA_TEST_TMP_ROOT: '/elsewhere/leak-3' }, '/tmp', 4242)).toBe(resolve('/elsewhere/leak-3'))
  })

  it('hands back a native absolute path however the caller spelled the pinned root', () => {
    // os.tmpdir() 原样返回这个值,而 path.join 的结果是本平台的原生写法:两边分隔符不一致,
    // 凡是拿 tmpdir() 去比对路径的用例都会红(Windows 上传 C:/… 进来就红过三个)
    expect(privateTmpRoot({ EA_TEST_TMP_ROOT: 'C:/elsewhere/leak-3' }, '/tmp', 4242)).toBe(resolve('C:/elsewhere/leak-3'))
    expect(privateTmpRoot({ EA_TEST_TMP_ROOT: 'relative-root' }, '/tmp', 4242)).toBe(resolve('relative-root'))
  })
})

describe('childEnv', () => {
  // 第三方原生模块加载器(node-addon-require-builtin,dsh 家族在用)的缓存目录指到私有目录里的固定位置:
  // 它默认建在 os.tmpdir() 下(POSIX)、按 uid 命名、设计上从不清理 —— Linux 的 CI 上永远是 1 个「残留」
  const nativeCache = join('/private', NATIVE_CACHE_NAME)

  it('on Windows points TEMP and TMP at the private root and keeps everything else', () => {
    const env = childEnv({ PATH: '/bin', HOME: '/home/t', TEMP: '/real', TMP: '/real' }, '/private', 'win32')
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/t', TEMP: '/private', TMP: '/private', EA_TEST_TMP_ROOT: '/private', NARB_NATIVE_CACHE_DIR: nativeCache })
  })

  it('drops Windows case variants — Temp/tmp would collide with TEMP/TMP', () => {
    const env = childEnv({ Temp: '/real', tmp: '/real', Path: '/bin' }, '/private', 'win32')
    expect(env).toEqual({ Path: '/bin', TEMP: '/private', TMP: '/private', EA_TEST_TMP_ROOT: '/private', NARB_NATIVE_CACHE_DIR: nativeCache })
  })

  it('overrides a native-cache dir the caller already had, on every platform', () => {
    // Windows 上它默认落在 %LOCALAPPDATA%:不覆盖的话测试会写进用户真实的目录
    expect(childEnv({ NARB_NATIVE_CACHE_DIR: '/somewhere-else' }, '/private', 'win32').NARB_NATIVE_CACHE_DIR).toBe(nativeCache)
    expect(childEnv({}, '/private', 'linux').NARB_NATIVE_CACHE_DIR).toBe(nativeCache)
  })

  it('on macOS / Linux swaps only TMPDIR, the one os.tmpdir reads — TEMP / TMP stay as they were', () => {
    // macOS 的系统临时目录在 /var/folders 下。把 TEMP / TMP 也指过去,「读 TEMP 的代码」就会落进
    // exportLog 拦掉的 /var —— 四个日志导出用例在 macOS 的 CI 上就这么红过(batch215)。
    const env = childEnv({ PATH: '/bin', HOME: '/home/t', TMPDIR: '/real' }, '/private', 'darwin')
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/t', TMPDIR: '/private', EA_TEST_TMP_ROOT: '/private', NARB_NATIVE_CACHE_DIR: nativeCache })
    expect(childEnv({ TEMP: '/set-by-someone' }, '/private', 'linux')).toEqual({
      TEMP: '/set-by-someone',
      TMPDIR: '/private',
      EA_TEST_TMP_ROOT: '/private',
      NARB_NATIVE_CACHE_DIR: nativeCache,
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
    // 登记簿与原生模块缓存目录是基础设施,不算残留
    writeFileSync(join(root, TRACKED_FILE), '')
    mkdirSync(join(root, NATIVE_CACHE_NAME))
    expect(leftovers(root)).toEqual(['a.txt', 'b-dir'])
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

  it('the budget is zero — anything left behind gets printed and tracked to its test file', () => {
    // 2026-11-29 batch219 之后:一轮全量的实测残留 0(Windows 连跑 9 轮;收尾之后又被写回来的目录由
    // 登记簿补删,不算)。此前按「最高平台实测 × 1.3」留下限,实测归零之后下限与预算都是 0 ——
    // 再出现残留不该被预算吞掉。macOS / Linux 以 CI 为准:红了就修,不回调预算。
    const highestPlatform = 0
    expect(LEAK_BUDGET).toBeGreaterThanOrEqual(Math.ceil(highestPlatform * 1.3))
    expect(LEAK_BUDGET).toBeLessThanOrEqual(0)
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

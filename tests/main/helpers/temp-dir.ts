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
//   //  在 describe 顶层或 beforeAll 里建、多个用例共用,或在 import 阶段(mock 的 getPath)就被用到的目录,
//   //  必须用 'file':默认作用域的目录在第一个用例结束后就没了(之后被测代码再往里写,目录又会出现,留到整轮结束才被补删)。
//   import { fileTmpDir } from '<rel>/helpers/temp-dir'
//   path.join(fileTmpDir(), 'cron-guard-test')               // 代替测试里直接写的 os.tmpdir():
//   //                                                        本文件专用的根,文件跑完连带下面的东西一起删
//   //  在 vi.hoisted 里(早于 import)要用它:await vi.hoisted(async () => { const { fileTmpDir } = await import(…); … })
// 收尾之后目录还可能被写回来(被测代码里挂着的定时器):跑在私有临时目录里时建过的目录会登记到登记簿,
// 整轮跑完再删一遍,见 scripts/lib/test-private-tmp.mjs 的 recordTrackedDir。
// 收尾钩子带显式的护栏时限 CLEANUP_TIMEOUT_MS(batch239):满载时删一万多个小文件会超过默认的 60 秒。
// 直接调用 mkdtemp 的测试文件由 tests/main/test-temp-dir-hygiene.test.ts 盘点。
// =============================================================

import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, afterEach } from 'vitest'
import { recordTrackedDir } from '../../../scripts/lib/test-private-tmp.mjs'

// fs 用原生 require 拿,不用 import:测试文件里一句 vi.mock('node:fs/promises', …) 会把 import 进来的
// rm 也换成替身,助手的清理就静默失效、目录每轮都留下(batch220 在 template-calibrate 上实测)。
// 原生 require 不经过 vitest 的 mock。
const nativeRequire = createRequire(import.meta.url)
const { mkdtempSync } = nativeRequire('node:fs') as typeof import('node:fs')
const fsp = nativeRequire('node:fs/promises') as typeof import('node:fs/promises')

export type TempDirScope = 'test' | 'file'

/** 本测试文件里建过的目录,按「何时删」分两份;vitest 按文件隔离模块,所以每个文件各有一份。 */
const perTest: string[] = []
const perFile: string[] = []
let fileBase = ''
let createdBy = ''

/** 哪个测试文件在用本助手(调用栈里第一个测试文件):登记簿带上它,整轮跑完补删时能报出是谁留下的。 */
function creator(): string {
  createdBy ||= (new Error().stack ?? '').match(/[\w./\\-]+\.test\.(?:ts|tsx|mjs):\d+/)?.[0] ?? ''
  return createdBy
}

function track(dir: string): string {
  // 跑在私有临时目录里时登记:整轮跑完由包装脚本按登记簿再删一遍 —— 被测代码里挂着的定时器会在
  // 文件跑完之后把目录建回来(见 scripts/lib/test-private-tmp.mjs 的 recordTrackedDir)
  recordTrackedDir(process.env.EA_TEST_TMP_ROOT, dir, creator())
  return dir
}

/**
 * 本文件专用的「临时目录根」(batch219)。几十个测试文件把 electron 的 userData 或自建的目录写成
 * `path.join(os.tmpdir(), '固定名')` / `join(os.tmpdir(), \`前缀-${Date.now()}\`)`,落在公共位置没人清;
 * 把其中的 `os.tmpdir()` 换成这个函数,文件里的结构不用动,东西就都落在一个文件跑完即删的目录下。
 * 同一个文件里多次调用返回同一个目录。
 *
 * vi.hoisted 早于 import 执行,hoisted 块里调不到它(import 的绑定还没初始化);要在那里用,只能写成
 * `await vi.hoisted(async () => { const { fileTmpDir } = await import('<rel>/helpers/temp-dir'); … })`,
 * vitest 会等这个块落定再执行 import。
 */
export function fileTmpDir(): string {
  fileBase ||= tempDir('ea-file-', { scope: 'file' })
  return fileBase
}

function withSeparator(prefix: string): string {
  return /[-_]$/.test(prefix) ? prefix : `${prefix}-`
}

/** 建一个临时目录,名字以 prefix 开头;默认当前用例结束后删,`scope: 'file'` 则整个文件跑完再删。 */
export function tempDir(prefix: string, { scope = 'test' }: { scope?: TempDirScope } = {}): string {
  const dir = track(mkdtempSync(join(tmpdir(), withSeparator(prefix))))
  ;(scope === 'file' ? perFile : perTest).push(dir)
  return dir
}

/** tempDir 的异步版。 */
export async function tempDirAsync(prefix: string, { scope = 'test' }: { scope?: TempDirScope } = {}): Promise<string> {
  const dir = track(await fsp.mkdtemp(join(tmpdir(), withSeparator(prefix))))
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

/**
 * 删目录的两个收尾钩子的护栏时限(batch239)。不是被测行为,只防卡死:本机 CPU 被别的应用占到约 98% 时,
 * 删一个有一万多个小文件的目录超过了 vitest 默认的 60 秒钩子时限(Hook timed out),用例本身都是过的。
 * 与 batch232 / 235 同一条规矩——按「机器压满时多久」定,不按空闲机器的实测。
 */
export const CLEANUP_TIMEOUT_MS = 300_000

afterEach(() => removeAll(perTest), CLEANUP_TIMEOUT_MS)
afterAll(() => removeAll(perFile), CLEANUP_TIMEOUT_MS)

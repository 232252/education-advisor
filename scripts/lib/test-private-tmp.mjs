// =============================================================
// 用私有的临时目录跑测试(batch212)
//
// 缺陷形态:batch208 / 211 清掉了直接 mkdtemp 的那一类,但还有 202 个测试文件不走 mkdtemp:
// electron 的 mock 把 userData 指到 os.tmpdir()(临时目录的根)、或用「时间戳 + 随机数」拼
// 目录名、或用固定名字的目录,全都不清理 —— 每跑一轮全量往系统临时目录留二十多个目录,
// 固定名字的还让两轮测试之间隔着上一轮留下的文件。逐个改 202 个文件不现实,也拦不住新的。
//
// 修法:从根上断 —— 跑测试时把系统临时目录指到一个私有目录(Windows 改 TEMP / TMP,其余平台改 TMPDIR),
// 跑完整个删掉。顺带得到一个不靠名单的棘轮:跑完数一数私有目录里还剩多少条目,超过预算就失败;
// 每迁一批测试到 tests/main/helpers/temp-dir.ts 就把预算压低。
//
// 契约:
//   - privateTmpRoot(env, tmpdir, pid):私有目录;调用方指定了 EA_TEST_TMP_ROOT 就用它
//     (跑完由调用方处理,用于逐文件的泄漏报告),并归一成本平台的原生绝对路径 —— os.tmpdir() 原样
//     返回这个值,path.join 的结果是原生写法,两边要对得上;
//   - recordTrackedDir(root, dir):测试助手建目录时登记(写进私有目录里的登记簿);
//   - sweepTracked(root) / finishRoot(root):一轮跑完按登记簿把助手建过的目录再删一遍
//     (收尾之后又被写回来的,或整组没跑、钩子没执行而没人删的),再数残留;只动私有目录之内的路径;
//   - childEnv(env, root, platform):子进程环境 —— 只改这个平台上 os.tmpdir() 真正读的变量
//     (Windows:TEMP / TMP,并去掉大小写变体;其余:TMPDIR),别的原样保留;唯一的例外是把第三方原生
//     模块加载器的缓存目录(NARB_NATIVE_CACHE_DIR)指进私有目录;
//   - leftovers(root):私有目录顶层条目名(目录不存在 → 空;登记簿与原生模块缓存目录不计);
//   - judge(count, budget):是否超预算与文案;
//   - sweepStale(tmpdir, now, { maxAgeMs }):清掉早先崩溃留下的私有目录(按名字、按修改时间)。
// =============================================================

import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * 跑完之后私有目录里允许剩下的条目数(测试没清理的)。只许往下调。
 * 2026-11-29 batch219 之后:一轮全量的实测残留 0(Windows 连跑 9 轮;收尾之后又被写回来的目录由
 * 登记簿补删,不算)。预算压到 0 —— 任何残留都会连同名字一起打印,按 npm run test:leaks -- --all
 * 追到具体的测试文件;macOS / Linux 以 CI 为准,红了就修,不回调预算。
 */
export const LEAK_BUDGET = 0
/** 早先崩溃留下的私有目录超过这个时间没人认领就清掉(并发的另一轮不会这么久) */
export const STALE_AGE_MS = 24 * 60 * 60 * 1000

const TEMP_VARS = new Set(['TEMP', 'TMP', 'TMPDIR'])
export const PRIVATE_ROOT_NAME = /^ea-t\d+$/
export const REPORT_ROOT_NAME = /^ea-leak-\d+(?:-\d+)?$/

export function privateTmpRoot(env, tmpdir, pid) {
  const pinned = env?.EA_TEST_TMP_ROOT
  // 指定的目录也归一成本平台的原生绝对路径:os.tmpdir() 原样返回它,而 path.join 的结果用的是本平台的分隔符,
  // Windows 上传 C:/… 进来两边就对不上,凡是拿 tmpdir() 去比对路径的用例都会红
  return pinned ? resolve(pinned) : join(tmpdir, `ea-t${pid}`)
}

/**
 * 子进程环境:只改这个平台上 os.tmpdir() 真正读的变量 —— Windows 读 TEMP / TMP,其余平台只读 TMPDIR。
 * 别的变量一律原样保留,测试环境要像真实环境:macOS 上本来没有 TEMP / TMP,硬塞一个会把「读 TEMP
 * 的代码」从 /tmp 挪到 /var/folders 下(2026-11-29 四个日志导出用例在 macOS 的 CI 上就这么红过)。
 * Windows 下环境变量名不分大小写,Temp / tmp 会与 TEMP / TMP 撞名,先去掉。
 * 例外只有一个:NARB_NATIVE_CACHE_DIR(第三方原生模块加载器的缓存目录,见 NATIVE_CACHE_NAME)。
 * @param {Record<string, string>} env
 * @param {string} root 私有目录
 * @param {NodeJS.Platform} [platform] 默认当前平台
 */
export function childEnv(env, root, platform = process.platform) {
  const swapped = platform === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR']
  const collides = (name) => (platform === 'win32' ? TEMP_VARS.has(name.toUpperCase()) : swapped.includes(name))
  const next = Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => !collides(name)))
  return {
    ...next,
    ...Object.fromEntries(swapped.map((name) => [name, root])),
    EA_TEST_TMP_ROOT: root,
    NARB_NATIVE_CACHE_DIR: join(root, NATIVE_CACHE_NAME),
  }
}

/** 助手登记它建过的目录的登记簿,放在私有目录里(一行一个绝对路径) */
export const TRACKED_FILE = '.ea-tracked-dirs'
/**
 * 第三方原生模块加载器的缓存在私有目录里的名字(node-addon-require-builtin:dsh 家族加载原生插件时用)。
 * 它默认把缓存建在 os.tmpdir() 下(POSIX;Windows 上在 %LOCALAPPDATA%)、按 uid 命名、设计上从不清理 ——
 * 测试拉起的 dsh 子进程继承了私有临时目录,于是缓存落在私有目录里,Linux 的 CI 上永远多出 1 个「残留」。
 * 用它自己支持的 NARB_NATIVE_CACHE_DIR 指到这里(见 childEnv),数残留时不计。
 */
export const NATIVE_CACHE_NAME = '.native-addon-cache'

/** 基础设施自己的条目:登记簿、原生模块缓存。不算残留。 */
const INFRA_ENTRIES = new Set([TRACKED_FILE, NATIVE_CACHE_NAME])

/**
 * 私有目录顶层条目名(目录不存在 → 空)。基础设施自己的条目不算残留。
 */
export function leftovers(root) {
  try {
    return readdirSync(root)
      .filter((name) => !INFRA_ENTRIES.has(name))
      .sort()
  } catch {
    return []
  }
}

/**
 * 测试助手建了一个目录:往登记簿记一笔(追加写;一行「路径 TAB 创建它的测试文件」,多个 worker 并发追加
 * 互不覆盖;测试文件那一列可为空)。
 * 没有私有目录(直接 npx vitest run)就不记 —— 那种跑法本来就不数残留。
 * 为什么要登记(batch219):被测代码里还挂着的异步工作——节流写盘的定时器、迟到的回调——会在
 * 测试文件跑完、助手删完目录之后把目录再建回来(worker 在高负载下不会立刻退出);全量加压跑
 * 每三四轮就多出一个 `ea-userdata-…` 下面的 `settings.json`。worker 是被硬杀的,进程的 exit 事件靠不住,
 * 所以整轮跑完由跑测试的那一方按登记簿再删一遍。
 */
export function recordTrackedDir(root, dir, createdBy = '') {
  if (!root) return
  appendFileSync(join(root, TRACKED_FILE), createdBy ? `${dir}\t${createdBy}\n` : `${dir}\n`)
}

function insideRoot(root, dir) {
  const rel = relative(resolve(root), resolve(dir))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 按登记簿把助手建过的目录再删一遍,然后删掉登记簿本身。只动私有目录之内的路径(登记簿坏了也不至于
 * 删到别处)。返回补删掉的目录 —— 只列当时还在的那些:收尾之后又被写回来的,或者整个一轮都没人删的
 * (文件里一个用例都没跑起来,钩子不执行);名字后面带上它里面的前几个条目,好认出是哪个测试文件留下的。
 */
export function sweepTracked(root, { remove = (dir) => rmSync(dir, { recursive: true, force: true }) } = {}) {
  let lines
  try {
    lines = readFileSync(join(root, TRACKED_FILE), 'utf8').split('\n')
  } catch {
    return []
  }
  const swept = []
  for (const line of lines) {
    const [rawPath, createdBy = ''] = line.trim().split('\t')
    const dir = rawPath.trim()
    if (!dir || !insideRoot(root, dir)) continue
    const present = existsSync(dir)
    if (present) swept.push(`${basename(dir)}${describeEntries(dir)}${createdBy ? ` ← ${createdBy}` : ''}`)
    remove(dir)
  }
  rmSync(join(root, TRACKED_FILE), { force: true })
  return swept
}

function describeEntries(dir) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return ''
  }
  if (names.length === 0) return ''
  return `(${names.slice(0, 3).join(', ')}${names.length > 3 ? ' …' : ''})`
}

/** 一轮跑完:先按登记簿补删,再数残留。包装脚本与逐文件的泄漏报告都走这里,口径只有一份。 */
export function finishRoot(root) {
  return { swept: sweepTracked(root), left: leftovers(root) }
}

export function judge(count, budget) {
  if (count <= budget) {
    return { ok: true, text: `测试私有临时目录残留 ${count} 个条目(预算 ${budget})` }
  }
  return {
    ok: false,
    text:
      `测试私有临时目录残留 ${count} 个条目,超过预算 ${budget}:有测试往 os.tmpdir() 下写了东西没清理。` +
      '新写的测试请用 tests/main/helpers/temp-dir.ts;存量的用 npm run test:leaks 找出来迁走,' +
      '迁完把 scripts/lib/test-private-tmp.mjs 的 LEAK_BUDGET 压低(只许往下调)。',
  }
}

/** 清掉 tmpdir 下名字像私有目录、且修改时间早于 maxAgeMs 的目录。返回清掉的个数。 */
export function sweepStale(
  tmpdir,
  now,
  { maxAgeMs = STALE_AGE_MS, remove = (dir) => rmSync(dir, { recursive: true, force: true }), stat = statSync, list = readdirSync } = {},
) {
  let swept = 0
  for (const name of list(tmpdir)) {
    if (!PRIVATE_ROOT_NAME.test(name) && !REPORT_ROOT_NAME.test(name)) continue
    const full = join(tmpdir, name)
    try {
      if (now - stat(full).mtimeMs < maxAgeMs) continue
      remove(full)
      swept += 1
    } catch {
      // 别的进程正占着 / 已经没了:不管
    }
  }
  return swept
}

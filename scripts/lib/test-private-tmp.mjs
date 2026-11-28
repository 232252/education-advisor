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
//     (跑完由调用方处理,用于逐文件的泄漏报告);
//   - childEnv(env, root, platform):子进程环境 —— 只改这个平台上 os.tmpdir() 真正读的变量
//     (Windows:TEMP / TMP,并去掉大小写变体;其余:TMPDIR),别的原样保留;
//   - leftovers(root):私有目录顶层条目名(目录不存在 → 空);
//   - judge(count, budget):是否超预算与文案;
//   - sweepStale(tmpdir, now, { maxAgeMs }):清掉早先崩溃留下的私有目录(按名字、按修改时间)。
// =============================================================

import { readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 跑完之后私有目录里允许剩下的条目数(测试没清理的)。只许往下调。
 * 2026-11-29 一轮全量的实测(整轮一起跑,固定名字的目录在文件之间共用、只算一个):
 * Windows 50、macOS 42、Linux 38 —— 留出约四成余量,免得偶发的时序抖动把 CI 打红。
 * 哪个文件还在留,看逐文件的口径:npm run test:leaks -- --all(整轮的数字对它不敏感)。
 */
export const LEAK_BUDGET = 70
/** 早先崩溃留下的私有目录超过这个时间没人认领就清掉(并发的另一轮不会这么久) */
export const STALE_AGE_MS = 24 * 60 * 60 * 1000

const TEMP_VARS = new Set(['TEMP', 'TMP', 'TMPDIR'])
export const PRIVATE_ROOT_NAME = /^ea-t\d+$/
export const REPORT_ROOT_NAME = /^ea-leak-\d+(?:-\d+)?$/

export function privateTmpRoot(env, tmpdir, pid) {
  return env?.EA_TEST_TMP_ROOT || join(tmpdir, `ea-t${pid}`)
}

/**
 * 子进程环境:只改这个平台上 os.tmpdir() 真正读的变量 —— Windows 读 TEMP / TMP,其余平台只读 TMPDIR。
 * 别的变量一律原样保留,测试环境要像真实环境:macOS 上本来没有 TEMP / TMP,硬塞一个会把「读 TEMP
 * 的代码」从 /tmp 挪到 /var/folders 下(2026-11-29 四个日志导出用例在 macOS 的 CI 上就这么红过)。
 * Windows 下环境变量名不分大小写,Temp / tmp 会与 TEMP / TMP 撞名,先去掉。
 * @param {Record<string, string>} env
 * @param {string} root 私有目录
 * @param {NodeJS.Platform} [platform] 默认当前平台
 */
export function childEnv(env, root, platform = process.platform) {
  const swapped = platform === 'win32' ? ['TEMP', 'TMP'] : ['TMPDIR']
  const collides = (name) => (platform === 'win32' ? TEMP_VARS.has(name.toUpperCase()) : swapped.includes(name))
  const next = Object.fromEntries(Object.entries(env ?? {}).filter(([name]) => !collides(name)))
  return { ...next, ...Object.fromEntries(swapped.map((name) => [name, root])), EA_TEST_TMP_ROOT: root }
}

export function leftovers(root) {
  try {
    return readdirSync(root).sort()
  } catch {
    return []
  }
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

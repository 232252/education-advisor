// scripts/lib/test-private-tmp.mjs 的类型声明。
// 这个库原本只被 scripts/ 下的脚本与 tests/ 下的用例 import(tsc 不检查 tests/);batch219 起
// tests/main/helpers/temp-dir.ts 与 src/main/services/dsh/__tests__ 下的用例也用它,这两处受 tsc 检查。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

export const LEAK_BUDGET: number
export const STALE_AGE_MS: number
export const TRACKED_FILE: string
export const NATIVE_CACHE_NAME: string
export const PRIVATE_ROOT_NAME: RegExp
export const REPORT_ROOT_NAME: RegExp

export type Env = Record<string, string | undefined>

/** 私有目录;调用方指定了 EA_TEST_TMP_ROOT 就用它(归一成本平台的原生绝对路径)。 */
export function privateTmpRoot(env: Env | undefined, tmpdir: string, pid: number): string
/** 子进程环境:只改这个平台上 os.tmpdir() 真正读的变量,其余原样保留;原生模块缓存目录指进私有目录。 */
export function childEnv(env: Env | undefined, root: string, platform?: NodeJS.Platform): Record<string, string>
/** 私有目录顶层条目名(不含登记簿与原生模块缓存目录;目录不存在 → 空)。 */
export function leftovers(root: string): string[]
export function judge(count: number, budget: number): { ok: boolean; text: string }
/** 测试助手建了一个目录:往私有目录里的登记簿记一笔(可带上创建它的测试文件)。没有私有目录就不记。 */
export function recordTrackedDir(root: string | undefined, dir: string, createdBy?: string): void
/** 按登记簿把助手建过的目录再删一遍,删掉登记簿本身;返回补删掉的目录(带里面的条目与创建它的测试文件)。 */
export function sweepTracked(
  root: string,
  options?: { remove?: (dir: string) => void },
): string[]
/** 一轮跑完:先按登记簿补删,再数残留。 */
export function finishRoot(root: string): { swept: string[]; left: string[] }
export function sweepStale(
  tmpdir: string,
  now: number,
  options?: {
    maxAgeMs?: number
    remove?: (dir: string) => void
    stat?: (dir: string) => { mtimeMs: number }
    list?: (dir: string) => string[]
  },
): number

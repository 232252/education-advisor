// scripts/lib/startup-profile.mjs 的类型声明。
// 这个库被 tests/main/startup-profile.test.ts import(tsc 不检查 tests/,这里是为了编辑器与以后的 src 用例)。
// 库里新增导出而这里没跟上时,用到的对方会报「没有这个导出」—— 以库为准,在这里补上。

/** 预加载脚本记下的一次最外层 require。 */
export type StartupLoadRow = {
  /** 被 require 的名字(入口那次是 index.cjs 的完整路径) */
  request: string
  ms: number
  /** 进程启动后第几毫秒开始的 */
  at: number
}

/** scripts/lib/startup-require-timing.cjs 写出的启动报告。 */
export type StartupReport = {
  node: string
  electron: string | null
  elapsedMs: number
  entryLoads: StartupLoadRow[]
  outermostLoads: number
  topLevelMs: number
  /** 启动期间加载过的 npm 包(按 node_modules 下的包名,带 scope 的写成 @scope/name) */
  packages: string[]
  /** 每个包是被谁 require 的(dist/main = 入口包自己;其余是 node_modules/<包名>) */
  importers?: Record<string, string[]>
  /** (batch244)每个 npm 包第一次被加载的耗时(含它带起来的下级),以及是不是在入口包求值期间 */
  packageLoads?: StartupPackageRow[]
}

/** 预加载脚本记下的一个 npm 包的首次加载。 */
export type StartupPackageRow = {
  name: string
  ms: number
  /** 进程启动后第几毫秒开始的 */
  at: number
  /** 这次加载发生在入口包(dist/main/index.cjs)求值期间 */
  duringEntry: boolean
}

/** 读启动报告下结论:名单上的包只要出现在加载名单里就是问题。 */
export function judgeStartupProfile(
  report: StartupReport | null | undefined,
  options: { forbidden: readonly string[] },
): { entryMs: number | null; problems: string[] }

/** 启动期间加载的 npm 包分成「入口包求值期间」与「之后才加载」两组,各按耗时从大到小。 */
export function attributeEntryLoad(report: StartupReport | null | undefined): {
  duringEntry: Array<{ name: string; ms: number }>
  afterEntry: Array<{ name: string; ms: number }>
}

// =============================================================
// 主进程启动闭包:只在个别功能里用到的外部包(batch242)
//
// 这些包不许在 src/main 的模块顶层被加载——入口包一求值它们就整份加载,而主进程启动时并不需要它们。
// 名单是 2026-11-29 的启动剖析里照出来的;两处用它:源码级守卫用例(tests/main/startup-lazy-externals.test.ts)
// 与本机的 npm run startup:profile -- --assert-not(在真实产物上核对)。
// 新增一个包时:先量它确实在启动时被加载、且启动路径用不到,再把它加进名单并改成用到才加载。
// =============================================================

export const LAZY_EXTERNALS = Object.freeze([
  'selfsigned',
  '@larksuiteoapi/node-sdk',
  'xlsx',
  'pinyin-pro',
  // batch243:它和它的依赖占了启动时加载的 27 个 npm 包里的 15 个,只有「下载并安装」用得到;启动时的检查更新走 GitHub API,与它无关
  'electron-updater',
])

// 不进名单的一个(2026-11-29 按包归因量过):cross-spawn 一家在入口包求值期间约 17–30 毫秒,是剩下最贵的;
// 但启动路径真的用得到它——eaaBridge.initialize() 里有一条不等结果的 doctor 探活会起子进程。改成用到才加载
// 只是把它从「入口包求值」挪到「首次起子进程」,同样在出窗口之前,启动时间不变,所以不动。

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const specifier = (pkg) => `['"]${pkg}(?:/[^'"]*)?['"]`

/**
 * 一份源码(先去注释)对包 `name` 的「模块顶层加载」有哪几种:
 *   - 'import':顶层静态 import / export … from(不带 type;跨行的也算)
 *   - 'bare':顶层副作用 import('包名')
 *   - 'load':顶层 const / let / var 接住一个拿包名当第一个实参的加载调用(createRequire(...)('包名') 这类)
 * 类型引用(import type)、函数体内的加载、动态 import 都不算 —— 它们不在这条规矩要拦的范围里。
 */
export function topLevelLoadKinds(source, name) {
  const pkg = escapeRegExp(name)
  const kinds = []
  if (new RegExp(`^\\s*(?:import|export)\\s+(?!type\\b)[^;'"]*?from\\s*${specifier(pkg)}`, 'm').test(source)) kinds.push('import')
  if (new RegExp(`^\\s*import\\s*${specifier(pkg)}`, 'm').test(source)) kinds.push('bare')
  if (new RegExp(`^(?:const|let|var)\\s+[^=\\n]+=[^\\n]*\\(\\s*${specifier(pkg)}\\s*\\)`, 'm').test(source)) kinds.push('load')
  return kinds
}

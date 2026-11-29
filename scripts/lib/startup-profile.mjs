// =============================================================
// 主进程启动剖析(batch242):启动那一下,入口包加载了多久、加载了哪些 npm 包
//
// 为什么要有它:主进程启动要先求值整份入口包。2026-11-29 实测这一步本机暖启动 460–540 毫秒、冷启动约 1 秒,
// 之后到窗口可见只要约 370 毫秒 —— 出窗口的时间一半多花在这里。可「启动闭包里有什么」只有真起一次应用
// 才知道:静态看 import 图要跟着几百个模块走,Type 的 import 擦掉后与运行时也不一样。
//
// 做法:scripts/lib/startup-require-timing.cjs 经 NODE_OPTIONS=--require 挂进主进程,包住 Module._load,
// 到点把「最外层 require 的耗时」与「加载过的 npm 包」写成 JSON;judgeStartupProfile 读这份报告下结论。
// 只能在本机跑(要起真应用、会弹一下窗口),不进 CI;CI 里盯「名单上的包不许在模块顶层加载」的是
// tests/main/startup-lazy-externals.test.ts。
// =============================================================

/**
 * 读启动报告下结论。forbidden 里的包只要出现在加载名单里就是问题(名字按 node_modules 下的包名,
 * 带 scope 的写成 @scope/name;给子路径时按包名前缀算,如 @larksuiteoapi/node-sdk)。
 */
export function judgeStartupProfile(report, { forbidden }) {
  const problems = []
  if (!report || typeof report !== 'object') return { entryMs: null, problems: ['没有启动报告(预加载脚本没跑起来?)'] }
  const entry = (report.entryLoads ?? []).reduce((max, row) => Math.max(max, row.ms), 0)
  const loaded = new Set(report.packages ?? [])
  for (const name of forbidden) {
    if ([...loaded].some((pkg) => pkg === name || pkg.startsWith(`${name}/`))) {
      problems.push(`主进程启动时加载了 ${name}(只该在用到时加载)`)
    }
  }
  return { entryMs: entry || null, problems }
}

/**
 * (batch244)启动期间加载的 npm 包,按「入口包求值期间」与「之后才加载」分组,各按耗时从大到小。
 * 每个包的耗时含它带起来的所有下级(首次加载那一次的包含耗时)——入口包那段时间里哪些包最贵、哪个包其实
 * 不在入口包求值里(挪它不省启动时间),看这里。报告里没记每个包的耗时(旧报告)时两组都是空。
 */
export function attributeEntryLoad(report) {
  const duringEntry = []
  const afterEntry = []
  for (const row of report?.packageLoads ?? []) {
    if (!row || typeof row.name !== 'string' || !Number.isFinite(row.ms)) continue
    ;(row.duringEntry ? duringEntry : afterEntry).push({ name: row.name, ms: row.ms })
  }
  const byCost = (a, b) => b.ms - a.ms || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  return { duringEntry: duringEntry.sort(byCost), afterEntry: afterEntry.sort(byCost) }
}

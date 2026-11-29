// 主进程启动剖析的预加载脚本:包住 Module._load,记三样东西,到点写进 EA_REQUIRE_TIMING_OUT 指定的文件。
//   - 最外层 require 的耗时(入口包同步加载花了多久,含它带起来的所有下级与顶层求值)
//   - 加载过的所有 npm 包(按 node_modules/<包名> 归并,带 scope 的取两段),以及各是「谁」require 的
//     (记直接父模块:dist/main/index.cjs 说明是入口包自己顶层 require 的,node_modules/… 说明是另一个包带起来的)
//   - (batch244)每个 npm 包第一次被加载的耗时(含它带起来的下级),以及它是不是在入口包求值期间加载的——
//     「启动期间加载过」不等于「占入口包的时间」:入口包求值完才被 require 的包,挪走它不省启动时间
// 用法由 scripts/startup-profile.mjs 负责(NODE_OPTIONS=--require <本文件>),不要手工挂。
// NODE_OPTIONS 对所有进程生效:只剖析主进程(browser),渲染进程与 utility 进程不挂。
const { writeFileSync } = require('node:fs')
const Module = require('node:module')

const out = process.env.EA_REQUIRE_TIMING_OUT
if (out && !(process.versions.electron && process.type !== 'browser')) {
  const rows = []
  const packages = new Map()
  /** 包名 → 首次加载的耗时行(与 packages 的键一致) */
  const packageLoads = new Map()
  let depth = 0
  /** 此刻是否正在求值入口包(最外层那次 require 的就是 index.cjs) */
  let inEntry = false
  const isEntry = (request) => /[\\/]dist[\\/]main[\\/]index\.cjs$/.test(String(request))
  const packageName = (filename) => {
    const text = String(filename).replace(/\\/g, '/')
    const at = text.lastIndexOf('/node_modules/')
    if (at < 0) return null
    const segments = text.slice(at + '/node_modules/'.length).split('/')
    return segments[0].startsWith('@') ? `${segments[0]}/${segments[1]}` : segments[0]
  }
  const describe = (filename) => {
    const text = String(filename ?? '').replace(/\\/g, '/')
    const name = packageName(text)
    if (name) return `node_modules/${name}`
    return /[\\/]dist[\\/]main[\\/]/.test(text) ? 'dist/main' : text.split('/').pop() || '(unknown)'
  }
  const record = (request, parent) => {
    try {
      const name = packageName(Module._resolveFilename(request, parent))
      if (!name) return null
      const importers = packages.get(name) ?? new Set()
      importers.add(describe(parent?.filename))
      packages.set(name, importers)
      return name
    } catch {
      // 解析不出文件名的(内置模块的别名等)不记
      return null
    }
  }
  const originalLoad = Module._load
  Module._load = function timedLoad(request, parent, isMain) {
    const outermost = depth === 0
    const entry = outermost && isEntry(request)
    const started = performance.now()
    // 入口包是同步求值的:它求值期间的下级加载都算「入口包的」
    if (entry) inEntry = true
    depth += 1
    try {
      return originalLoad.call(this, request, parent, isMain)
    } finally {
      depth -= 1
      const ms = Math.round((performance.now() - started) * 100) / 100
      const name = record(request, parent)
      if (name && !packageLoads.has(name)) {
        packageLoads.set(name, { name, ms, at: Math.round(started), duringEntry: inEntry && !outermost })
      }
      if (outermost) rows.push({ request, ms, at: Math.round(started) })
      if (entry) inEntry = false
    }
  }

  setTimeout(() => {
    const total = rows.reduce((sum, row) => sum + row.ms, 0)
    const payload = {
      node: process.version,
      electron: process.versions.electron ?? null,
      elapsedMs: Math.round(performance.now()),
      entryLoads: rows.filter((row) => isEntry(row.request)),
      outermostLoads: rows.length,
      topLevelMs: Math.round(total),
      packages: [...packages.keys()].sort(),
      importers: Object.fromEntries([...packages].map(([name, importers]) => [name, [...importers].sort()])),
      packageLoads: [...packageLoads.values()],
    }
    try {
      writeFileSync(out, JSON.stringify(payload, null, 1))
    } catch (error) {
      process.stderr.write(`[startup-profile] 报告写不出: ${error.message}\n`)
    }
  }, Number(process.env.EA_REQUIRE_TIMING_MS || 15000))
}

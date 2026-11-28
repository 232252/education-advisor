// scripts/lib/dsh-native-check.mjs — 随包 Node 能否加载运行时闭包里的原生插件
//
// 升随包 Node 时,JS 部分有全量测试盖着,原生插件(.node)却没有:它们是预编译件,跨大版本
// 能不能加载只有真加载一次才知道;`dsh --version` 不加载它们,所以「dsh 能起来」证明不了。
// batch206 升到 26.13.1 时手工验过一遍,这里把它固化成 verify:dsh --dist 的一道门禁:
//   解出 dsh-runtime.zip → 找出本平台的 .node 预编译件 → 用 resources/dsh-node 里的 Node 逐个加载。
// 直接 require 预编译件本身,而不是 require 所在的包:有的包(如 @img/sharp-win32-x64)的
// exports 不暴露包根,按包名 require 并不合法;而「这个 .node 能不能被这版 Node 加载」正是要回答的问题。
// 一个预编译件都没有也判失败:那时这道检查什么都没证明。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { extractZipSync } from './store-zip.mjs'

/**
 * node_modules 下本平台的 .node 预编译件:{ abs, rel },按相对路径排序。
 * 平台目录的两种写法都认:prebuilds/win32-x64/… 与 win32_x64/…。
 */
export function nativeFiles(nodeModulesDir, { platform, arch }) {
  const platformPath = new RegExp(`${platform}[-_]${arch}`)
  const found = []
  const visit = (dir) => {
    let items
    try {
      items = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      const full = join(dir, item.name)
      if (item.isDirectory()) visit(full)
      else if (item.name.endsWith('.node') && platformPath.test(full.slice(nodeModulesDir.length + 1))) {
        found.push({ abs: full, rel: full.slice(nodeModulesDir.length + 1).split(sep).join('/') })
      }
    }
  }
  visit(nodeModulesDir)
  // 码位序,不随系统区域设置变
  return found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
}

const PROBE = `
const files = JSON.parse(process.argv[1])
let failed = 0
for (const file of files) {
  try {
    const loaded = require(file.abs)
    console.log('loaded ' + file.rel + (loaded && typeof loaded === 'object' ? ' (' + Object.keys(loaded).length + ' exports)' : ''))
  } catch (err) {
    failed += 1
    console.log('FAILED ' + file.rel + ' ' + (err && err.code ? err.code + ' ' : '') + String(err && err.message).slice(0, 300))
  }
}
process.exit(failed ? 1 : 0)
`

/**
 * 用 node 逐个 require files,只认协议行:每行 'loaded <rel> …' 或 'FAILED <rel> <原因>'。
 * stderr 不进结果(加载失败时系统加载器的原始报错也在 stderr,噪音多);进程没跑起来、
 * 或没打印完就退出时,补一行 FAILED 说明原因。
 */
export function runProbe(node, files, cwd) {
  const { status, stdout, stderr, error } = spawnSync(node, ['-e', PROBE, '--', JSON.stringify(files)], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  })
  const lines = (stdout ?? '').split(/\r?\n/).filter((line) => /^(loaded|FAILED) /.test(line))
  if (lines.length === 0) {
    // 进程没跑起来,或在打印任何一行之前就崩了
    const reason = error ? error.message : lastLines(stderr) || `exit ${status}`
    return [`FAILED (probe did not run) ${reason}`]
  }
  if (lines.length < files.length) {
    lines.push(`FAILED (probe stopped after ${lines.length} of ${files.length}) ${lastLines(stderr) || `exit ${status}`}`)
  }
  return lines
}

/** stderr 的最后三行,压成一行。 */
function lastLines(text) {
  return String(text ?? '')
    .trim()
    .split(/\r?\n/)
    .slice(-3)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' | ')
    .slice(0, 300)
}

/**
 * 把 runtimeZip 解到临时目录,用 node(随包 Node)逐个加载本平台的 .node 预编译件。
 * 返回 { ok, files, lines, detail, workDirRemoved };临时目录总是删除。
 * run 可注入(测试用),签名同 runProbe。
 */
export function checkNativeAddons({
  runtimeZip,
  node,
  platform = process.platform,
  arch = process.arch,
  workDir = mkdtempSync(join(tmpdir(), 'ea-dsh-native-')),
  run = runProbe,
}) {
  let result
  try {
    extractZipSync(runtimeZip, workDir)
    const files = nativeFiles(join(workDir, 'node_modules'), { platform, arch })
    if (files.length === 0) {
      result = {
        ok: false,
        files: [],
        lines: [],
        detail: `运行时闭包里没有 ${platform}-${arch} 的原生插件,这道检查什么都没证明(dsh 确实不再带原生模块时,调整本检查)`,
      }
    } else {
      const lines = run(node, files, workDir)
      const ok = lines.length === files.length && lines.every((line) => line.startsWith('loaded '))
      const failed = lines.filter((line) => line.startsWith('FAILED ')).join('; ')
      result = {
        ok,
        files: files.map((file) => file.rel),
        lines,
        detail: ok
          ? files.map((file) => file.rel).join(', ')
          : failed || `运行器只输出了 ${lines.length} / ${files.length} 行`,
      }
    }
  } catch (err) {
    result = { ok: false, files: [], lines: [], detail: err instanceof Error ? err.message : String(err) }
  }
  rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  result.workDirRemoved = !existsSync(workDir)
  return result
}

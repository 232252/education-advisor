#!/usr/bin/env node
// =============================================================
// scripts/verify-dsh-package.mjs
//
// dsh 后端的「装配可启动性」门禁。
//
// 为什么单独立一个脚本：dsh 是缺省后端，但整套测试都是打桩的假客户端，
// 所以「SDK 没装 / 装成了 devDependency / 没随包解出真实文件」这类问题
// **测试一个都抓不到**，而它们的症状是装了出来的 app 每次 AI 调用都失败。
//
// 检查项：
//  1. @deepseek-ai/dsh-sdk-client 在 dependencies（devDependencies 里打包态必死）
//  2. 已安装的 sdk-client 带运行时依赖 @deepseek-ai/dsh，且版本与已装的一致
//  3. dsh 的可执行入口在真实磁盘上存在
//  4. asarUnpack 只有操作系统要映射的原生文件。dsh 闭包在 STORE zip 里，
//     不在 app.asar.unpacked。整树解包是反模式。
//  5. 仓库里仍可有 pnpm（开发机 / CI 打包用）。教师运行时闭包和安装包
//     不得含 pnpm / @pnpm/exe：连接中心直接改写 profile 链接，不再在
//     教师机上跑官方 dsh plugin add。
//  6. 瘦身排除安全网：被 files 负向过滤的包不在 web/sdk profile 的硬依赖闭包里
//     （闭包只走 dependencies；optionalDependencies 是"可缺席"的，正是按需补装的前提）
//  7. office-kit 随包组件：config/office-kit.json 清单在位（prepackage 生成，
//     兼作损坏修复通道的资产定位）
//  8. 可选 --dist <win-unpacked>：核对 runtime zip / dsh-im zip / office-kit
//     落位，教师包不含 pnpm，瘦身负向过滤生效，app.asar 里有主进程包，
//     随包 Node 的版本等于钉点、满足 dsh 的 engines.node，并能离线跑 dsh --version
//     （这一条此前只是注释，没有代码；batch206 补上）；还能加载解压后的运行时
//     闭包里本平台的全部 .node 预编译件（升随包 Node 时最先断的是原生插件）。
//     这一道证明不了 sdk profile 与 IM web 宿主起得来 —— 那是 npm run verify:dsh:boot
//     （tests/main/dsh-dist-boot.test.ts，batch221），收尾时会提示去跑。
//     另查连接中心宿主瘦身（batch222）：归档里的官方界面包只剩宿主例外，
//     清单 uiRowsDisabled 与归档对得上。
//  9. 运行时归档只装运行时文件（batch224）：两个 zip 里不含 source map / 类型声明 / .ts 源码 /
//     @deepseek-ai/* 的 docs 与 README（规则在 scripts/lib/runtime-archive.mjs，打包时执行，
//     这里对产物再核对一遍）。
//
// 用法: npm run verify:dsh [-- --dist release/win-unpacked]
// 退出码: 0 全部通过 / 1 有失败项
// =============================================================

import { listZipEntries } from './lib/store-zip.mjs'
import {
  LIVE_MISSING_PEERS,
  OFFICIAL_UI_PREFIX,
  dependencyShipSet,
  filesToExclude,
  runtimeArchivePackages,
  uiRowsDisabledByArchive,
} from './lib/install-layout.mjs'
import { DSH_NODE_VERSION, bootsDsh, probeNodeVersion, satisfiesNodeRange } from './lib/node-runtime.mjs'
import { checkNativeAddons } from './lib/dsh-native-check.mjs'
import { junkInArchive } from './lib/runtime-archive.mjs'
import { asarCoPinnedNested } from './lib/vendor-pins.mjs'
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SDK = '@deepseek-ai/dsh-sdk-client'
const RUNTIME = '@deepseek-ai/dsh'
// @pnpm/exe 的平台包名按构建机走（optionalDependencies 各平台各装一份）。
const PNM_EXE_DIR = join('node_modules', '@pnpm', `exe.${process.platform}-${process.arch}`)
const PNM_EXE = join(PNM_EXE_DIR, process.platform === 'win32' ? 'pnpm.exe' : 'pnpm')
const PNM_MJS = join('node_modules', 'pnpm', 'bin', 'pnpm.mjs')
const PNM_DIST = join('node_modules', 'pnpm', 'dist', 'node_modules')
// electron-builder.yml files 里被负向排除的包（体积/按需化）。
// 对 web/sdk profile 是硬依赖的包不能进这个清单 —— 见第 6 项安全网。
// libreoffice-kit-win32-x64 2026-11-09 起随包（当日决策预解压，第四轮改为
// 随包 zip 首用本地解压）——包本体进本清单，zip 的在位性由 --dist 单独断言。
// 字体三包 2026-11-11 起排除：纯构建期依赖，vite 发射进 dist 后包体不被
// 任何运行时代码引用（lxgw 曾因 @import url 悬空在打包态整体 404，
// 修法见 src/renderer/main.tsx 注释）。
const SLIM_EXCLUDED_PACKAGES = [
  '@deepseek-ai/libreoffice-kit-win32-x64',
  '@deepseek-ai/dsh-experimental-inspector',
  '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice',
  'sherpa-onnx-node',
  'sherpa-onnx-win-x64',
  '@deepseek-ai/dsh-experimental-liveshare',
  '@deepseek-ai/dsh-experimental-client-ui-forge',
  'lxgw-wenkai-webfont',
  '@fontsource/jetbrains-mono',
  '@fontsource-variable/inter',
]
// dsh-official-bundles 的 PROFILE_TEMPLATES：web 与 sdk 是本 app 用到的两个
// profile（教师对话 sdk、连接中心 web）。
const PROFILE_BUNDLE_ROOTS = [
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
  '@deepseek-ai/dsh-sdk-app',
]

const failures = []
const checks = []
function check(ok, label, detail = '') {
  checks.push(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(label)
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

const pkg = readJson(join(ROOT, 'package.json'))
const deps = pkg.dependencies ?? {}
const devDeps = pkg.devDependencies ?? {}

check(
  Boolean(deps[SDK]) && !devDeps[SDK],
  `${SDK} 是 dependencies 条目`,
  deps[SDK] ? `声明版本 ${deps[SDK]}` : devDeps[SDK] ? '被挪到了 devDependencies(打包态会缺)' : '未声明',
)

let sdkManifest = null
try {
  sdkManifest = readJson(join(ROOT, 'node_modules', SDK, 'package.json'))
} catch {
  check(false, `${SDK} 已安装到 node_modules`, 'require 不到它的 package.json')
}
if (sdkManifest) {
  const want = sdkManifest.dependencies?.[RUNTIME]
  check(Boolean(want), `已装 SDK 声明运行时依赖 ${RUNTIME}`, want ?? '未声明(子进程无从启动)')
  let installed = null
  try {
    installed = readJson(join(ROOT, 'node_modules', RUNTIME, 'package.json'))
  } catch {
    check(false, `${RUNTIME} 已安装到 node_modules`)
  }
  if (installed) {
    check(
      !want || want === installed.version,
      'SDK 与 dsh 运行时版本一致',
      `SDK 要 ${want}，实装 ${installed.version}`,
    )
    const binField = installed.bin
    const binRel = typeof binField === 'object' && binField ? binField.dsh : binField
    check(Boolean(binRel), `${RUNTIME} 声明了 dsh 可执行入口`, String(binField ?? '无 bin 字段'))
    if (binRel) {
      const entry = join(ROOT, 'node_modules', RUNTIME, binRel)
      check(existsSync(entry), 'dsh 入口在真实磁盘上存在', entry)
      verifyDist(entry, binRel)
    }
  }
}

const builderYml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
check(
  builderYml.includes('# >>> install-layout-unpack') &&
    builderYml.includes('"**/*.node"') &&
    !/["']\*\*\/node_modules\/\*\*["']/.test(builderYml) &&
    !builderYml.includes('node_modules/@deepseek-ai/**'),
  'asarUnpack 只解原生文件（整树 / @deepseek-ai scope 解包已移除）',
)
const lock = readJson(join(ROOT, 'package-lock.json'))
const ship = dependencyShipSet(lock)
const archive = runtimeArchivePackages(lock)
const excluded = new Set(filesToExclude(lock))
const peersMissingFromArchive = LIVE_MISSING_PEERS.filter((name) => !archive.has(name))
const peersStillInShip = LIVE_MISSING_PEERS.filter((name) => ship.has(name))
check(
  peersMissingFromArchive.length === 0,
  'dsh-scope 等 15 个 peer 包在 runtime 闭包里',
  peersMissingFromArchive.join(', '),
)
check(
  peersStillInShip.length === 0,
  '这 15 个 peer 不在 electron-builder 的 dependencies 遍历里（files: node_modules/** 带不上它们）',
  peersStillInShip.join(', '),
)
const peersNotExcluded = LIVE_MISSING_PEERS.filter((name) => !builderYml.includes(`!node_modules/${name}/**`))
check(
  peersNotExcluded.length === 0,
  'electron-builder.yml 把这 15 个 peer 排除出安装目录（它们只在 runtime zip 里）',
  peersNotExcluded.join(', '),
)
check(
  !excluded.has('better-sqlite3') && !excluded.has('pdfjs-dist') && !excluded.has('@napi-rs/canvas'),
  '主进程仍要的 better-sqlite3 / pdfjs-dist / canvas 没有被排除',
)
check(!builderYml.includes('compression: store') && !builderYml.includes('-mx=0'), '安装包没有改成不压缩')
check(builderYml.includes('after-all-artifact-build.mjs'), 'electron-builder 在 Setup 落盘后跑体积门禁')

const releaseYml = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')
check(!releaseYml.includes('--prepackaged') && !releaseYml.includes(' --pd'), 'release.yml 不把已有目录交给打包器')
check(releaseYml.includes('check-pack-budget.mjs'), 'release.yml 跑安装包体积门禁')
check(releaseYml.includes('--publish never'), 'release.yml 在体积门禁通过前不上传安装包')
check(releaseYml.includes('run-electron-builder.mjs'), 'release.yml 经打包包装器调用 electron-builder')
const installerScript = pkg.scripts['package:installer'] ?? ''
check(installerScript.startsWith('npm run prepackage &&'), 'package:installer 先跑 prepackage')
check(
  installerScript.includes('run-electron-builder.mjs') && !installerScript.includes('--prepackaged'),
  'package:installer 走打包包装器',
)

const toolchainInArchive = [...archive].filter((name) => name === 'pnpm' || name.startsWith('@pnpm/exe'))
check(
  toolchainInArchive.length === 0,
  '教师运行时闭包不含 pnpm / @pnpm/exe',
  toolchainInArchive.join(', '),
)
check(excluded.has('pnpm'), 'electron-builder 排除清单含 pnpm（不进教师安装目录）')

// 仓库 / CI 仍可用检出里的 pnpm，只是不打进教师包。
if (existsSync(join(ROOT, PNM_EXE)) || existsSync(join(ROOT, PNM_MJS))) {
  checks.push('SKIP 仓库内 pnpm 仍可用（开发机/CI 打包，不进教师运行时）')
}

// ---- office-kit 按需组件清单（win32）----
// config/office-kit.json 由 prepackage 生成且 gitignore —— 干净检出（CI）没有
// 它属正常，SKIP；在位但内容坏才是真问题。打包产物内的在位性由 --dist 断言
// （resources/config/office-kit.json）把关，那里缺失仍会 hard fail。
if (process.platform === 'win32') {
  const manifestPath = join(ROOT, 'config', 'office-kit.json')
  if (!existsSync(manifestPath)) {
    checks.push('SKIP office-kit 清单在位 (config/office-kit.json) — 未跑 prepackage（干净检出属正常，--dist 断言管打包产物）')
  } else {
    let manifestOk = false
    let manifestDetail = '文件在但内容坏（缺 asset/sha256/bytes 字段）'
    try {
      const manifest = readJson(manifestPath)
      manifestOk = Boolean(manifest.asset && manifest.sha256 && manifest.bytes > 0)
      if (manifestOk) manifestDetail = `${manifest.asset} (${(manifest.bytes / 1024 / 1024).toFixed(0)}MB)`
    } catch {
      /* detail 保持默认 */
    }
    check(manifestOk, 'office-kit 清单在位 (config/office-kit.json)', manifestDetail)
  }
}

// ---- 瘦身排除安全网：排除包不得是活跃 profile 的硬依赖 ----
verifyBundleClosure()

function dependencyClosure(roots) {
  const seen = new Set()
  const queue = [...roots]
  while (queue.length > 0) {
    const name = queue.pop()
    if (seen.has(name)) continue
    seen.add(name)
    let pkg
    try {
      pkg = readJson(join(ROOT, 'node_modules', ...name.split('/'), 'package.json'))
    } catch {
      continue
    }
    // 只走 dependencies（硬依赖）。optionalDependencies 是"可缺席"的——
    // libreoffice-kit 平台包正是经 optionalDependencies 按需补装的前提。
    for (const dep of Object.keys(pkg.dependencies ?? {})) queue.push(dep)
  }
  return seen
}

function verifyBundleClosure() {
  const closure = dependencyClosure(PROFILE_BUNDLE_ROOTS)
  const offenders = SLIM_EXCLUDED_PACKAGES.filter((name) => closure.has(name))
  check(
    offenders.length === 0,
    '瘦身排除包不在 web/sdk profile 硬依赖闭包内',
    offenders.length > 0 ? `这些包被排除但会被 profile 硬加载，必须移出 files 排除清单：${offenders.join(', ')}` : `${closure.size} 个包的闭包已核对`,
  )
}

/**
 * 随包 Node（resources/dsh-node）：在位、`--version` 等于钉点、满足已装 dsh 的
 * engines.node、能用它拉起 dsh --version、能加载运行时闭包里的原生插件。此前这里没有任何
 * 检查：打包机上放着哪个版本的 node 就随包哪个（本机曾是 09-30 暂存的 v22.23.2，低于 dsh 的
 * engines 下限）。dsh 入口用 node_modules 里已装的那份（runtime zip 的内容另由下面的清单核对；
 * 原生插件那道则直接在解压后的 runtime zip 上做）。
 */
function verifyBundledNode(dist, dshEntry) {
  const bundled = join(dist, 'resources', 'dsh-node', process.platform === 'win32' ? 'node.exe' : 'node')
  const wanted = `v${DSH_NODE_VERSION}`
  if (!existsSync(bundled)) {
    check(false, `随包 Node 在位 (resources/dsh-node, ${wanted})`, bundled)
    return
  }
  let reported = ''
  try {
    reported = probeNodeVersion(bundled)
  } catch (err) {
    check(false, `随包 Node 能运行并报告 ${wanted}`, `--version 失败：${err instanceof Error ? err.message : String(err)}`)
    return
  }
  check(reported === wanted, `随包 Node 报告 ${wanted}`, `实际 ${reported}`)
  const engines = readJson(join(ROOT, 'node_modules', RUNTIME, 'package.json')).engines?.node
  try {
    check(
      typeof engines === 'string' && satisfiesNodeRange(reported, engines),
      `随包 Node 满足 ${RUNTIME} 的 engines.node`,
      typeof engines === 'string' ? `${reported} vs ${engines}` : 'dsh 没有声明 engines.node',
    )
  } catch (err) {
    check(false, `随包 Node 满足 ${RUNTIME} 的 engines.node`, err instanceof Error ? err.message : String(err))
  }
  if (reported !== wanted) return
  try {
    const dshVersion = bootsDsh(bundled, dshEntry)
    check(true, '随包 Node 能离线拉起 dsh --version', dshVersion)
  } catch (err) {
    const detail = err instanceof Error ? `${err.message}${err.stderr ? ` ${err.stderr}` : ''}` : String(err)
    check(false, '随包 Node 能离线拉起 dsh --version', detail.slice(0, 400))
    return
  }
  // 升随包 Node 的最大风险在原生插件（.node 是预编译件，跨大版本能不能加载只有真加载才知道）：
  // 用包里的 Node 在解压后的运行时闭包上逐个加载一次。
  const native = checkNativeAddons({ runtimeZip: join(dist, 'resources', 'dsh-runtime', 'dsh-runtime.zip'), node: bundled })
  check(
    native.ok,
    `随包 Node 能加载运行时闭包里的原生插件（${native.files.length} 个 .node 预编译件）`,
    native.detail.slice(0, 400),
  )
}

/**
 * 连接中心宿主瘦身（batch222）：归档里的官方界面包只剩宿主例外，清单里的停用行与归档对得上。
 * 宿主启动时按清单的 uiRowsDisabled 生成 --patch；清单与归档不是同一次 prepackage 产出的就会对不上。
 */
function verifyOfficialUi(dist, runtimeSet) {
  const lock = readJson(join(ROOT, 'package-lock.json'))
  const inZip = new Set()
  for (const name of runtimeSet) {
    const hit = /^node_modules\/(@deepseek-ai\/dsh-client-ui-[^/]+)\/package\.json$/.exec(name)
    if (hit) inZip.add(hit[1])
  }
  const expected = [...runtimeArchivePackages(lock)].filter((name) => name.startsWith(OFFICIAL_UI_PREFIX))
  const extra = [...inZip].filter((name) => !expected.includes(name))
  const missing = expected.filter((name) => !inZip.has(name))
  check(
    extra.length === 0 && missing.length === 0,
    `runtime zip 里的官方界面包只剩宿主例外（${expected.length} 个，DSH_CORE_RUNTIME.md §3.2）`,
    [...extra.map((name) => `多出 ${name}`), ...missing.map((name) => `缺 ${name}`)].join('; '),
  )
  let manifest = null
  try {
    manifest = readJson(join(dist, 'resources', 'config', 'dsh-runtime.json'))
  } catch {
    manifest = null
  }
  const want = uiRowsDisabledByArchive(lock)
  const got = Array.isArray(manifest?.uiRowsDisabled) ? manifest.uiRowsDisabled : null
  check(
    got !== null && JSON.stringify(got) === JSON.stringify(want),
    '运行时清单的 uiRowsDisabled 与归档对得上（连接中心启动时据此停用官方界面行）',
    got === null ? '清单里没有 uiRowsDisabled（归档不是这份 prepackage 产出的？）' : '',
  )
}

/**
 * 运行时归档只装运行时文件（batch224）。规则在 scripts/lib/runtime-archive.mjs、打包时执行；
 * 这里对产物再核对一遍：归档不是这次 prepackage 产出的、或者规则被人绕过，都在这里红。
 */
function verifyNoDevFiles(label, names) {
  const offenders = junkInArchive([...names])
  const byKind = new Map()
  for (const item of offenders) byKind.set(item.kind, (byKind.get(item.kind) ?? 0) + 1)
  check(
    offenders.length === 0,
    `${label} 不含开发文件（source map / 类型声明 / .ts 源码 / docs / README）`,
    offenders.length === 0
      ? ''
      : `${[...byKind].map(([kind, count]) => `${kind} ×${count}`).join('; ')}，例如 ${offenders
          .slice(0, 3)
          .map((item) => item.name)
          .join('、')}`,
  )
}

function verifyDist(entry, binRel) {
  const at = process.argv.indexOf('--dist')
  if (at < 0) return
  const dist = resolve(process.argv[at + 1] || '')
  const unpackedRoot = join(dist, 'resources', 'app.asar.unpacked')
  check(
    !existsSync(join(unpackedRoot, 'node_modules', '@deepseek-ai', 'dsh-scope')),
    'dsh-scope 没有散落在 app.asar.unpacked（peer 包在 runtime zip 里）',
  )
  verifyBundledNode(dist, entry)
  const runtimeZip = join(dist, 'resources', 'dsh-runtime', 'dsh-runtime.zip')
  const imZip = join(dist, 'resources', 'dsh-im', 'dsh-im.zip')
  let runtimeNames = []
  let imNames = []
  try {
    runtimeNames = listZipEntries(runtimeZip)
  } catch (err) {
    check(false, 'dsh-runtime.zip 可列出', err instanceof Error ? err.message : String(err))
  }
  try {
    imNames = listZipEntries(imZip)
  } catch (err) {
    check(false, 'dsh-im.zip 可列出', err instanceof Error ? err.message : String(err))
  }
  const runtimeSet = new Set(runtimeNames)
  const imSet = new Set(imNames)
  check(runtimeSet.has('node_modules/@deepseek-ai/dsh/lib/bin.js'), 'runtime zip 含 dsh 入口')
  for (const peer of LIVE_MISSING_PEERS) {
    check(
      runtimeSet.has(`node_modules/${peer}/package.json`),
      `runtime zip 含 ${peer}`,
    )
  }
  check(imSet.has('package.json') && imSet.has('node_modules/qrcode/package.json'), 'dsh-im zip 含插件与 qrcode')
  check(imSet.has('integrations/eaa-panel/package.json'), 'dsh-im zip 含侧栏插件')
  const pnpmZipHits = runtimeNames.filter(
    (name) => name === 'node_modules/pnpm' || name.startsWith('node_modules/pnpm/') || name.startsWith('node_modules/@pnpm/exe'),
  )
  check(pnpmZipHits.length === 0, 'runtime zip 不含 pnpm / @pnpm/exe', pnpmZipHits.slice(0, 5).join(', '))
  check(!existsSync(join(dist, 'resources', 'dsh-im', 'node_modules')), 'dsh-im 依赖没有再散落成目录')
  verifyOfficialUi(dist, runtimeSet)
  verifyNoDevFiles('runtime zip', runtimeSet)
  verifyNoDevFiles('dsh-im zip', imSet)
  let unpackedFiles = 0
  const countUnpacked = (dir) => {
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const p = join(dir, name)
      try {
        if (statSync(p).isDirectory()) countUnpacked(p)
        else unpackedFiles += 1
      } catch {
        /* skip */
      }
    }
  }
  countUnpacked(unpackedRoot)
  check(unpackedFiles < 800, 'app.asar.unpacked 文件数受控', `${unpackedFiles} 个（上限 800）`)
  check(
    existsSync(join(dist, 'resources', 'config', 'office-kit.json')),
    '打包产物内 office-kit 清单在位 (resources/config/office-kit.json)',
    '随包后兼作损坏修复通道的资产定位与校验',
  )
  // 瘦身负向过滤生效性：这些路径在 electron-builder.yml files 里被排除，
  // 出现即说明过滤配置被改坏（体积/散文件数回归）。
  const slimExcluded = [
    join(unpackedRoot, 'node_modules', 'pnpm', process.platform === 'win32' ? 'pnpm.exe' : 'pnpm'),
    ...SLIM_EXCLUDED_PACKAGES.map((name) => join(unpackedRoot, 'node_modules', ...name.split('/'))),
  ]
  for (const gone of slimExcluded) {
    check(!existsSync(gone), `瘦身排除项未混入产物 (${gone.slice(dist.length + 1)})`)
  }
  // locales 白名单（electronLanguages + afterPack 双保险）
  const localesDir = join(dist, 'locales')
  if (existsSync(localesDir)) {
    const paks = readdirSync(localesDir).filter((n) => n.endsWith('.pak'))
    check(
      paks.every((n) => n === 'zh-CN.pak' || n === 'en-US.pak'),
      '打包产物 locales 只含 zh-CN/en-US',
      paks.filter((n) => n !== 'zh-CN.pak' && n !== 'en-US.pak').join(', '),
    )
  }
  check(!existsSync(join(dist, 'dxcompiler.dll')), 'WebGPU 的 dxcompiler.dll 已修剪')
  if (process.platform === 'win32') {
    // libreoffice-kit 不再预解压随包（SLIM 排除清单已断言包目录缺席）；随包
    // 只有 1 个 zip，必须与 config 清单同名字节数一致（首用本地解压的物料，
    // 缺了/坏了都会在首次 AI 转 PDF 时退化到在线下载）。
    let kitZipOk = false
    let kitZipDetail
    try {
      const kitZips = readdirSync(join(dist, 'resources', 'office-kit')).filter((n) => n.endsWith('.zip'))
      const kitManifest = readJson(join(dist, 'resources', 'config', 'office-kit.json'))
      if (kitZips.length === 1 && kitZips[0] === kitManifest.asset) {
        const zipBytes = statSync(join(dist, 'resources', 'office-kit', kitZips[0])).size
        kitZipOk = zipBytes === kitManifest.bytes
        kitZipDetail = kitZipOk
          ? `${kitZips[0]}（${(zipBytes / 1024 / 1024).toFixed(1)}MB，与清单一致）`
          : `字节数不符：zip ${zipBytes} ≠ 清单 ${kitManifest.bytes}`
      } else {
        kitZipDetail = `zip ${kitZips.join(', ') || '无'} vs 清单 ${kitManifest.asset}`
      }
    } catch (err) {
      kitZipDetail = `读取失败：${err instanceof Error ? err.message : String(err)}`
    }
    check(kitZipOk, 'office-kit 随包 zip 在位且与清单一致（首用本地解压物料）', kitZipDetail)
  }
  // source map 是散文件数第一大头（~1.07 万个），混回来会拖慢安装写盘。
  const maps = []
  const total = { files: 0, bytes: 0 }
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const p = join(dir, name)
      let st
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) walk(p)
      else {
        total.files += 1
        total.bytes += st.size
        if (name.endsWith('.map') && maps.length < 3) maps.push(p.slice(dist.length + 1))
      }
    }
  }
  walk(dist)
  check(maps.length === 0, '产物内无 source map 散文件', maps.join(', '))

  // ---- 第三轮瘦身（junk 大扫除 + 字体出包）内容级核查 ----
  // 教训（lxgw 字体子集丢失，见 spec 勘误）：只查大件存在性抓不到小文件
  // 缺失。这里对 sweep 的每条规则做双向核查：删干净了（junk == 0）、
  // 没删过头（包根 package.json 全在位、字体资产真被发射）。
  const PROTECTED_SCOPES = new Set(['@deepseek-ai', '@earendil-works'])
  const PROTECTED_PKGS = new Set(['pnpm', 'pdfjs-dist', 'typescript'])
  const isProtectedPath = (parts) =>
    parts[0]?.startsWith('@')
      ? PROTECTED_SCOPES.has(parts[0]) || PROTECTED_PKGS.has(`${parts[0]}/${parts[1] ?? ''}`)
      : PROTECTED_PKGS.has(parts[0])
  const nmTrees = [
    [join(unpackedRoot, 'node_modules'), 'node_modules'],
    [join(dist, 'resources', 'dsh-im', 'node_modules'), 'dsh-im/node_modules'],
  ]
  let dtsResidue = 0
  let licenseResidue = 0
  const pkgJsonMissing = []
  const auditTree = (nmRoot) => {
    if (!existsSync(nmRoot)) return
    // 包根 package.json 在位性（模块解析链命脉，runtime.ts 靠它定位入口）
    for (const top of readdirSync(nmRoot)) {
      if (top.startsWith('.')) continue // .bin / .pnpm 等非包目录
      const topPath = join(nmRoot, top)
      if (!statSync(topPath).isDirectory()) continue
      const pkgDirs = top.startsWith('@')
        ? readdirSync(topPath).map((d) => join(top, d))
        : [top]
      for (const pd of pkgDirs) {
        if (!existsSync(join(nmRoot, pd, 'package.json'))) pkgJsonMissing.push(pd.split('\\').join('/'))
      }
    }
    const walkAudit = (dir, parts) => {
      let entries
      try {
        entries = readdirSync(dir)
      } catch {
        return
      }
      for (const name of entries) {
        const p = join(dir, name)
        let st
        try {
          st = statSync(p)
        } catch {
          continue
        }
        if (st.isDirectory()) {
          const next = [...parts, name]
          if (isProtectedPath(next)) continue
          walkAudit(p, next)
        } else {
          if (/\.(d\.ts|d\.mts|d\.cts)$/.test(name)) dtsResidue += 1
          else if (/^(licen[cs]e|copying|notice|patents)/i.test(name) && !/\.(js|mjs|cjs|ts|mts|cts|tsx|json|map)$/i.test(name))
            licenseResidue += 1
        }
      }
    }
    walkAudit(nmRoot, [])
  }
  for (const [nmRoot] of nmTrees) auditTree(nmRoot)
  check(
    pkgJsonMissing.length === 0,
    'sweep 后每个包根的 package.json 都在位',
    pkgJsonMissing.length > 0 ? `缺失：${pkgJsonMissing.slice(0, 5).join(', ')}` : '两棵 node_modules 全量核对',
  )
  check(
    dtsResidue === 0,
    '保护树（@deepseek-ai 等）外无 *.d.ts 残留',
    dtsResidue > 0 ? `残留 ${dtsResidue} 个` : '含 dsh-im 树',
  )
  const noticesPath = join(dist, 'resources', 'THIRD-PARTY-NOTICES.txt')
  let noticesBytes = 0
  try {
    noticesBytes = statSync(noticesPath).size
  } catch {
    /* 缺文件按 0 处理 */
  }
  check(
    licenseResidue === 0 && noticesBytes > 1024 * 1024,
    'LICENSE 已聚合为 THIRD-PARTY-NOTICES.txt',
    licenseResidue > 0
      ? `仍散落 ${licenseResidue} 个许可文件`
      : noticesBytes <= 1024 * 1024
        ? '聚合文件缺失或过小（<1MB）'
        : `${(noticesBytes / 1024 / 1024).toFixed(1)}MB`,
  )
  // 字体出包双向断言：app.asar 内 CSS 要么带哈希资产 url（修好），要么连
  // url 都没有（未引字体）；出现 './files/lxgwwenkai' 即 @import 悬空 404
  // 的原始签名（批注手写体会静默回退楷体）。
  const asarPath = join(dist, 'resources', 'app.asar')
  if (existsSync(asarPath)) {
    const asarText = readFileSync(asarPath, 'latin1')
    const emitted = asarText.split('lxgwwenkai-light-subset-').length - 1
    const dangling = asarText.includes('./files/lxgwwenkai')
    check(
      emitted >= 90 && !dangling,
      '霞鹜文楷 light 子集已发射进渲染产物（批注手写体可用）',
      dangling
        ? `CSS 仍有 ${emitted} 处悬空 ./files/ 引用（404 回退楷体）`
        : `${emitted} 处按需加载分片引用`,
    )
  }
  const asarP = join(dist, 'resources', 'app.asar')
  if (existsSync(asarP)) {
    try {
      const header = readAsarHeader(asarP)
      const inAsar = (rel) => {
        let node = { files: header.files }
        for (const part of rel.split('/')) {
          node = node?.files?.[part]
          if (!node) return null
        }
        return node
      }
      const mainOnly = inAsar('node_modules/electron-updater/package.json')
      check(Boolean(mainOnly && !mainOnly.unpacked), '主进程专用包已收进 app.asar（electron-updater 无 unpacked 标记）')
      // extract-zip 在 Node 26 上解「压缩数据超过 32 KiB」的 DEFLATE 条目会挂死,运行时解压
      // 已改走 src/main/utils/zip-extract 并移除了该依赖;它重新出现(哪怕是间接带入)要有人看一眼。
      check(!inAsar('node_modules/extract-zip/package.json'), 'extract-zip 不在 app.asar（运行时解压已不依赖它）')
      const pdf = inAsar('node_modules/pdfjs-dist/package.json')
      check(Boolean(pdf && !pdf.unpacked), 'pdfjs-dist 在 app.asar 内')
      const mainEntry = inAsar('dist/main/index.cjs')
      check(Boolean(mainEntry && !mainEntry.unpacked), '主进程产物在 app.asar 归档内')
      check(!inAsar('node_modules/@deepseek-ai/dsh-scope/package.json'), 'dsh-scope 不在 app.asar')
      // vendored pi-ai 不得对「成组钉死」的依赖用自己的一份:根里升了某个依赖而 pi-ai 清单没动时,
      // npm 会给 pi-ai 单独再装一份,打包后 pi-ai 用旧的那份(typebox 就这么漂过:根 1.4.7、pi-ai 一份 1.4.3)。
      // 只按「包名重复」判不行:同一个包不同版本各就各位是常态。源码级的同一约束见 verify:vendor。
      const vendorPkg = JSON.parse(readFileSync(join(ROOT, 'vendor', 'pi-ai', 'package.json'), 'utf8'))
      const own = asarCoPinnedNested(header, pkg, vendorPkg, 'node_modules/@earendil-works/pi-ai')
      check(
        own.length === 0,
        'vendored pi-ai 用的是应用那一份成组钉死的依赖（没有自带副本进 app.asar）',
        own.length ? `${own.join(', ')} —— 见 npm run verify:vendor` : '',
      )
    } catch (err) {
      check(false, 'app.asar 头可解析', err instanceof Error ? err.message : String(err))
    }
  }
  console.log(
    `产物统计: ${total.files} 个文件, ${(total.bytes / 1024 / 1024).toFixed(0)} MB 解包体积`,
  )
}

/** 读 app.asar 的 JSON 头（electron/asar 的 pickle 布局：[4B][4B headerSize][4B strLen][json]）。 */
function readAsarHeader(asarPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const sizeBuf = Buffer.alloc(8)
    readSync(fd, sizeBuf, 0, 8, 0)
    const headerSize = sizeBuf.readUInt32LE(4)
    const headerBuf = Buffer.alloc(headerSize)
    readSync(fd, headerBuf, 0, headerSize, 8)
    const strLen = headerBuf.readUInt32LE(4)
    return JSON.parse(headerBuf.slice(8, 8 + strLen).toString('utf8'))
  } finally {
    closeSync(fd)
  }
}

console.log(`verify-dsh-package: ${checks.length - failures.length}/${checks.length} 通过`)
for (const line of checks) if (!line.startsWith('PASS')) console.log('  ' + line)
if (failures.length) {
  console.error(`\ndsh 装配门禁失败 ${failures.length} 项：`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
const distAt = process.argv.indexOf('--dist')
if (distAt >= 0) {
  // 这里的 --dist 项证明的是「装得对、版本对、原生插件能加载」;sdk profile 与 IM web 宿主
  // 起不起得来是另一道门禁(batch221),别把这里的全绿当成「面板一定能打开」
  console.log(
    `\n启动门禁(解压后真实拉起 sdk profile 与 IM web 宿主、取回连接中心根页面)要另跑：\n  npm run verify:dsh:boot -- ${resolve(process.argv[distAt + 1] || '')}`,
  )
}

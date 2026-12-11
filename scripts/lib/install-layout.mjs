// Which packages the Windows/mac/linux installer must keep out of the loose
// tree, and which ones Electron itself still has to load.
//
// electron-builder walks dependencies + optionalDependencies only. A blanket
// `node_modules/**` files glob does not ship peer-only packages. That is the
// v3.3.7-beta.1 failure: @deepseek-ai/dsh-scope (and 14 siblings) are
// peerDependencies, so they never entered app.asar or app.asar.unpacked.
// The same hole is called out in csthinker/deepseek-harness-desktop
// scripts/build-server.mjs (MIT): pnpm deploy with auto-install-peers=false
// drops dsh-scope, dsh-fs, and the rest of the peer closure.
//
// Smoke test on this tree (Electron 45, dsh 0.2.2-rc.1 and rc.5):
//   ELECTRON_RUN_AS_NODE=1 electron -e "require('node-addon-require-builtin').requireBuiltin('internal/modules/esm/loader')"
// rejects with "unsupported Electron runtime fingerprint" (supported:
// 43.0.0, 44.0.0, 44.7.0, 45.0.0-alpha.6). Stock node accepts it.
// So the child stays on vendor/dsh-node. The closure is one STORE zip,
// extracted under userData on first launch, not written file-by-file by NSIS.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export const NATIVE_GLOBS = ['**/*.node', '**/*.dll', '**/*.exe', '**/*.dylib', '**/*.so']

/**
 * Packages the live Windows install could not import. Peer-only; not in dsh's dependencies.
 * Recomputed for dsh 0.2.2-rc.5 (2026-11-28): `dsh-deepseek-account` became a regular
 * dependency, and rc.2–rc.5 moved bash / jobs / workflow / error / workspace-path to
 * peer-only. Keep this list equal to `runtimeArchivePackages(lock) − dependencyShipSet(lock)`.
 */
export const LIVE_MISSING_PEERS = [
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/dsh-anonymous-user-id',
  '@deepseek-ai/dsh-attachment',
  '@deepseek-ai/dsh-compaction',
  '@deepseek-ai/dsh-error',
  '@deepseek-ai/dsh-fs',
  '@deepseek-ai/dsh-llm-deepseek',
  '@deepseek-ai/dsh-ptc-runtime',
  '@deepseek-ai/dsh-sandbox',
  '@deepseek-ai/dsh-session-persistence',
  '@deepseek-ai/dsh-session-query',
  '@deepseek-ai/dsh-session-telemetry',
  '@deepseek-ai/dsh-session-title-llm',
  '@deepseek-ai/dsh-shell',
  '@deepseek-ai/dsh-spill',
  // new in 0.2.2-rc.2..rc.5
  '@deepseek-ai/dsh-bash-local',
  '@deepseek-ai/dsh-jobs',
  '@deepseek-ai/dsh-workflow',
  '@deepseek-ai/dsh-util-workspace-path',
]

/** Must be in the runtime zip. A lockfile link (vendor/pi-ai) can hide these from a naive walk. */
export const RUNTIME_REQUIRED_PACKAGES = [
  '@earendil-works/pi-telemetry',
]

/** Kept in the app image because the Electron main process imports them by name before any extract. */
export const APP_KEEP_ROOTS = [
  'better-sqlite3',
  'pdfjs-dist',
  '@napi-rs/canvas',
  'yaml',
  'ws',
  '@earendil-works/pi-ai',
  // Vite leaves a runtime require() for these, and they are also in the dsh
  // archive closure. Excluding them from app.asar made 3.3.7-beta.2 crash on
  // startup: Cannot find module 'cross-spawn' (and 'debug' is also required).
  'cross-spawn',
  'debug',
  // The yuanbao channel codec (adapters/yuanbao/codec.ts) imports it from the
  // main bundle, and the channel adapters are registered at startup. It is in the
  // dsh archive closure too, so without a keep root it would only exist
  // after the first-launch extract and the app would die on require().
  'protobufjs',
  // HEIC / TIFF import (ADR 0026) decodes TIFF with a lazy `import('sharp')` from
  // the main process, at any time after startup — including on the very first
  // import, before the dsh runtime archive has been extracted. sharp is in the
  // dsh archive closure too, so without a keep root it would be dropped from
  // app.asar and the first TIFF import would report a missing component.
  'sharp',
]

/** Present in node_modules for some builds, never shipped (size or on-demand zip). */
export const NOT_SHIPPED = [
  '@deepseek-ai/libreoffice-kit-win32-x64',
  '@deepseek-ai/libreoffice-kit-wasm',
  '@deepseek-ai/dsh-experimental-inspector',
  '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice',
  '@deepseek-ai/dsh-experimental-liveshare',
  '@deepseek-ai/dsh-experimental-client-ui-forge',
  'sherpa-onnx-node',
  'sherpa-onnx-win-x64',
  'sherpa-onnx-linux-x64',
  'lxgw-wenkai-webfont',
  '@fontsource/jetbrains-mono',
  '@fontsource-variable/inter',
]

export function isHostPackage(name) {
  if (name.includes('win32') && process.platform !== 'win32') return false
  if (name.includes('darwin') && process.platform !== 'darwin') return false
  if (name.includes('linux') && process.platform !== 'linux') return false
  if (process.platform === 'linux') {
    let musl = false
    try {
      const report = process.report?.getReport?.()
      musl = !report?.header?.glibcVersionRuntime
    } catch {
      musl = false
    }
    if (musl && (name.includes('-gnu') || name.endsWith('.linux-x64'))) return false
    if (!musl && name.includes('musl')) return false
  }
  return true
}

const UNPACK_BEGIN = '# >>> install-layout-unpack (generated by scripts/lib/install-layout.mjs — 勿手改) >>>'
const UNPACK_END = '# <<< install-layout-unpack <<<'
const EXCLUDE_BEGIN = '# >>> install-layout-exclude (generated by scripts/lib/install-layout.mjs — 勿手改) >>>'
const EXCLUDE_END = '# <<< install-layout-exclude <<<'
const OLD_UNPACK_BEGIN = '# >>> unpack-closure'
const OLD_UNPACK_END = '# <<< unpack-closure <<<'

export function indexLock(lock) {
  const by = new Map()
  for (const [key, value] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith('node_modules/')) continue
    const name = key.slice('node_modules/'.length)
    if (name.includes('/node_modules/')) continue
    by.set(name, value)
  }
  // npm records a `file:` / workspace install as a `link: true` stub under
  // node_modules/<name> and keeps the real dependency list on the resolved
  // entry (vendor/pi-ai). Walking only the stub dropped
  // @earendil-works/pi-telemetry from the runtime zip, so official llm-pi-ai
  // could not mount (`no adapter registered`).
  for (const [name, value] of [...by.entries()]) {
    if (!value?.link) continue
    const resolved = value.resolved
    if (typeof resolved !== 'string' || resolved.length === 0) continue
    const target = lock.packages?.[resolved]
    if (target !== undefined) by.set(name, target)
  }
  return by
}

/**
 * @param {Map<string, any>} by
 * @param {string[]} seeds
 * @param {{ peers?: boolean }} [opts]
 */
export function walkPackages(by, seeds, opts = {}) {
  const seen = new Set()
  const queue = [...seeds]
  while (queue.length > 0) {
    const name = queue.pop()
    if (!name || seen.has(name) || !by.has(name)) continue
    seen.add(name)
    const meta = by.get(name)
    for (const field of ['dependencies', 'optionalDependencies']) {
      for (const dep of Object.keys(meta[field] ?? {})) queue.push(dep)
    }
    if (opts.peers) {
      const optional = meta.peerDependenciesMeta ?? {}
      for (const dep of Object.keys(meta.peerDependencies ?? {})) {
        if (optional[dep]?.optional && !by.has(dep)) continue
        queue.push(dep)
      }
    }
  }
  return seen
}

/** What electron-builder will actually copy. Peers are absent on purpose. */
export function dependencyShipSet(lock) {
  const by = indexLock(lock)
  const root = lock.packages?.[''] ?? {}
  return walkPackages(
    by,
    [...Object.keys(root.dependencies ?? {}), ...Object.keys(root.optionalDependencies ?? {})],
    { peers: false },
  )
}

/**
 * Packages the stock node child must see as real files after the runtime zip
 * is extracted. Includes the peer closure electron-builder would drop.
 * @param {any} lock
 * @param {(name: string) => any} [readPackage] reads a package.json (null when absent)
 */
export function runtimeArchivePackages(lock, readPackage = readInstalledPackage) {
  const by = indexLock(lock)
  const notShipped = new Set(NOT_SHIPPED)
  const archive = walkPackages(by, ['@deepseek-ai/dsh'], { peers: true })
  for (const name of by.keys()) {
    if (name.startsWith('@deepseek-ai/') && !notShipped.has(name)) archive.add(name)
  }
  for (const name of notShipped) archive.delete(name)
  // 教师运行时不带 pnpm / @pnpm/exe。仓库和 CI 打包机仍可用检出里的 pnpm，
  // 只是不能打进教师 zip 或安装包（连接中心改写 profile 链接，不再 plugin add）。
  // libreoffice-kit 也不进这个 STORE zip。Windows 那份是单独的 deflate zip；
  // darwin arm64 的 kit 约 161MB，放进来会让 macOS 的 runtime zip 超过预算。
  for (const name of [...archive]) {
    if (name === 'pnpm' || name.startsWith('@pnpm/exe')) archive.delete(name)
    if (name.startsWith('@deepseek-ai/libreoffice-kit')) archive.delete(name)
  }
  // 官方界面包只留宿主例外（OFFICIAL_UI_PREFIX）
  for (const name of officialUiNotShipped(lock, readPackage)) archive.delete(name)
  return archive
}

/** Zip payload for this machine. Other platforms' optional binaries stay out. */
export function hostRuntimePackages(lock, readPackage = readInstalledPackage) {
  const archive = runtimeArchivePackages(lock, readPackage)
  for (const name of [...archive]) {
    if (!isHostPackage(name)) archive.delete(name)
  }
  return archive
}

// ------------------------------------------------------------------
// 连接中心宿主瘦身（docs/DSH_CORE_RUNTIME.md §3.2，batch222）
//
// 此前锁里全部 @deepseek-ai/* 都进运行时归档，「必去」的官方界面包一个不少。
// 规则：带 OFFICIAL_UI_PREFIX 的包按模式不随包，只留 IM 面板真正用到的「宿主例外」——
// IM 插件与 eaa-panel 在 dsh.client.inject 里声明的依赖，沿官方包的 dependencies /
// peerDependencies / client inject 能走到的全部包（面板只用这 9 个，2026-11-29 在真实
// 浏览器里逐个频道点过：裁掉其余 51 个，18 步的页面文字逐步一致、零报错）。
// 归档里没有的界面包，web profile 里对应的行必须停用：行 id 在打包时从随包的 patch 文件里取，
// 写进清单（dsh-runtime.json 的 uiRowsDisabled），宿主启动时据此生成 --patch。
// ------------------------------------------------------------------

/** 官方界面包的前缀。新版本再加同类界面包，只要仍带这个前缀，规则不用改。 */
export const OFFICIAL_UI_PREFIX = '@deepseek-ai/dsh-client-ui-'
/** 连接中心面板的起点：IM 插件、把它挂进侧栏的 eaa-panel。两者的 client inject 就是面板声明的全部界面依赖。 */
export const IM_PANEL_SEEDS = ['@xmanrui/dsh-im', 'eaa-dsh-im-panel']
/** 不在锁里、以 vendor 目录为准的面板插件。 */
const VENDORED_PLUGIN_DIRS = {
  '@xmanrui/dsh-im': 'vendor/dsh-im',
  'eaa-dsh-im-panel': 'vendor/dsh-im/integrations/eaa-panel',
}
/** 永不连坐的三个：启动器、web 宿主、前端外壳。外壳引用全部界面包，但它是留下的那一个。 */
export const NEVER_UI_DISABLED = ['@deepseek-ai/dsh', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-web-frontend']

function packageDir(name) {
  const vendored = VENDORED_PLUGIN_DIRS[name]
  return vendored ? join(ROOT, vendored) : join(ROOT, 'node_modules', ...name.split('/'))
}

export function readInstalledPackage(name) {
  try {
    return JSON.parse(readFileSync(join(packageDir(name), 'package.json'), 'utf8'))
  } catch {
    return null
  }
}

export function readInstalledPatch(name, file) {
  try {
    return readFileSync(join(packageDir(name), file), 'utf8')
  } catch {
    return ''
  }
}

/** 官方 patch 文件里的 `!!js` 标签：取表达式原文，不求值（与 src/main/services/dsh/hardening.ts 同一个写法）。 */
const JS_TAG = /** @type {import('yaml').ScalarTag} */ ({
  identify: (value) =>
    Boolean(value && typeof value === 'object' && value !== null && Object.hasOwn(value, '__js')),
  tag: 'tag:yaml.org,2002:js',
  resolve: (value) => ({ __js: String(value) }),
})

/**
 * 浏览器侧的一条依赖边：官方包的 dependencies / optionalDependencies / peerDependencies（锁里没有再看磁盘上的
 * package.json），加上任何包的 dsh.client.inject。面板插件自己的 dependencies 是宿主那一侧的，与界面无关，不走。
 */
function clientEdges(name, by, readPackage) {
  const meta = by.get(name) ?? {}
  let pkg = null
  try {
    pkg = readPackage(name)
  } catch {
    pkg = null
  }
  const edges = new Set()
  if (name.startsWith('@deepseek-ai/')) {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(meta[field] ?? pkg?.[field] ?? {})) edges.add(dep)
    }
  }
  for (const dep of pkg?.dsh?.client?.inject ?? []) {
    if (typeof dep === 'string') edges.add(dep)
  }
  return edges
}

/** IM 面板真正需要的包：从 IM_PANEL_SEEDS 出发沿浏览器侧的依赖边能走到的全部包。 */
export function webHostUiClosure(lock, readPackage = readInstalledPackage) {
  const by = indexLock(lock)
  const seen = new Set()
  const queue = [...IM_PANEL_SEEDS]
  while (queue.length > 0) {
    const name = queue.pop()
    if (!name || seen.has(name)) continue
    seen.add(name)
    for (const dep of clientEdges(name, by, readPackage)) queue.push(dep)
  }
  return seen
}

/** 按规则不随包的官方界面包：带前缀、且不在宿主例外里。 */
export function officialUiNotShipped(lock, readPackage = readInstalledPackage) {
  const keep = webHostUiClosure(lock, readPackage)
  return new Set(
    [...indexLock(lock).keys()].filter((name) => name.startsWith(OFFICIAL_UI_PREFIX) && !keep.has(name)),
  )
}

/** `--patch` 能改的那一层的行：顶层数组的元素，及其 insert 列表里的元素。预设树（config.plugins）不算。 */
function loaderRows(node, out) {
  if (Array.isArray(node)) {
    for (const item of node) loaderRows(item, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (typeof node.id === 'string' && typeof node.name === 'string') out.push({ id: node.id, name: node.name })
  if (node.insert) loaderRows(node.insert, out)
  return out
}

function patchRows(text) {
  if (!text.trim()) return []
  try {
    return loaderRows(parse(text, { customTags: [JS_TAG], version: '1.1' }), [])
  } catch {
    return []
  }
}

function patchFilesOf(pkg) {
  const listed = pkg?.dsh?.bundle?.patch
  if (typeof listed === 'string') return [listed]
  return Array.isArray(listed) ? listed.filter((f) => typeof f === 'string') : []
}

/**
 * 连接中心跑的 web profile 由哪几个 bundle 组成（官方 PROFILE_TEMPLATES.web，现为 dsh-base + dsh-web-app）。
 * 只有这些 bundle 的行在 web profile 里真的存在；可选项束（插件市场、推荐等）默认是关的，`--patch` 去停
 * 它们的行只会换来一条「目标行不存在」的 Loader 警告。读不到官方清单时按这两个兜底。
 */
export function webProfileBundles(root = ROOT) {
  try {
    const req = createRequire(join(root, 'package.json'))
    const templates = req('@deepseek-ai/dsh-official-bundles').PROFILE_TEMPLATES
    const bundles = templates?.web?.bundles
    if (Array.isArray(bundles) && bundles.length > 0) return bundles.filter((b) => typeof b === 'string')
  } catch {
    // 装不上官方清单时用兜底
  }
  return ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
}

/**
 * 归档里没有某些界面包之后，web profile 里必须停用的行 id（排序去重）。
 * 停的是「名字落在不随包的包上」的行，外加连坐：浏览器那一半落在这些包里的宿主包
 * （dsh-message-quotes → dsh-client-ui-chat 这种）的行也要停，否则浏览器会去加载不存在的模块；
 * 连坐要传递（束 → 插件 → 界面）。行只从 web profile 的 bundle 的 patch 文件里取。
 * @param {any} lock
 * @param {{ readPackage?: (name: string) => any, readPatch?: (name: string, file: string) => string, bundles?: string[] }} [options]
 * @returns {string[]}
 */
export function uiRowsDisabledByArchive(lock, { readPackage = readInstalledPackage, readPatch = readInstalledPatch, bundles } = {}) {
  const by = indexLock(lock)
  const archive = runtimeArchivePackages(lock, readPackage)
  const missing = officialUiNotShipped(lock, readPackage)
  const tainted = new Set(missing)
  for (let grew = true; grew; ) {
    grew = false
    for (const name of archive) {
      if (tainted.has(name) || NEVER_UI_DISABLED.includes(name)) continue
      if ([...clientEdges(name, by, readPackage)].some((dep) => tainted.has(dep))) {
        tainted.add(name)
        grew = true
      }
    }
  }
  const rows = new Set()
  for (const name of bundles ?? webProfileBundles()) {
    if (!archive.has(name)) continue
    let pkg = null
    try {
      pkg = readPackage(name)
    } catch {
      pkg = null
    }
    for (const file of patchFilesOf(pkg)) {
      for (const row of patchRows(readPatch(name, file))) {
        if (tainted.has(row.name)) rows.add(row.id)
      }
    }
  }
  return [...rows].sort()
}

function excludeCandidates(lock) {
  const names = new Set(runtimeArchivePackages(lock))
  for (const name of NOT_SHIPPED) names.add(name)
  // 官方界面包不随包:运行时归档里没有,app.asar 里也不许有(打包器哪天开始发货 peer,也不会把官方壳带回来)
  for (const name of officialUiNotShipped(lock)) names.add(name)
  for (const name of indexLock(lock).keys()) {
    if (name === 'pnpm' || name.startsWith('@pnpm/exe.') || name.startsWith('sherpa-onnx')) names.add(name)
    if (name.startsWith('@deepseek-ai/libreoffice-kit')) names.add(name)
  }
  return names
}

export function appKeepPackages(lock) {
  const by = indexLock(lock)
  const keep = walkPackages(by, APP_KEEP_ROOTS, { peers: false })
  // Packages that stay in app.asar still need their own dependency tree,
  // even when a dep is also in the dsh runtime archive. Stripping those
  // made 3.3.7-beta.2/beta.3 crash on startup (cross-spawn, then js-yaml).
  const wouldExclude = excludeCandidates(lock)
  for (const name of keep) wouldExclude.delete(name)
  const resident = [...dependencyShipSet(lock)].filter((name) => !wouldExclude.has(name))
  for (const name of walkPackages(by, resident, { peers: false })) keep.add(name)
  return keep
}

/** Archive members that must not also be loose files (or a second copy is only the keep set). */
export function filesToExclude(lock) {
  const keep = appKeepPackages(lock)
  return [...excludeCandidates(lock)].filter((name) => !keep.has(name)).sort()
}

export function asarUnpackEntries() {
  return NATIVE_GLOBS.map((glob) => `  - "${glob}"`)
}

export function fileExcludeEntries(names) {
  return names.map((name) => `  - "!node_modules/${name}/**"`)
}

function replaceSentinel(yml, beginNeedle, endNeedle, beginLine, endLine, body) {
  const beginAt = yml.indexOf(beginNeedle)
  const endAt = yml.indexOf(endNeedle)
  if (beginAt < 0 || endAt < 0 || endAt < beginAt) return null
  const lineStart = yml.lastIndexOf('\n', beginAt) + 1
  const endLineBreak = yml.indexOf('\n', endAt)
  return `${yml.slice(0, lineStart)}${beginLine}\n${body}\n${endLine}${yml.slice(endLineBreak)}`
}

export function syncInstallLayout(root) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const ship = dependencyShipSet(lock)
  const archive = runtimeArchivePackages(lock)
  const exclude = filesToExclude(lock)
  const missingPeers = LIVE_MISSING_PEERS.filter((name) => !archive.has(name))
  if (missingPeers.length > 0) {
    throw new Error(`runtime archive is missing required peers: ${missingPeers.join(', ')}`)
  }
  const missingRequired = RUNTIME_REQUIRED_PACKAGES.filter((name) => !archive.has(name))
  if (missingRequired.length > 0) {
    throw new Error(`runtime archive is missing required packages: ${missingRequired.join(', ')}`)
  }
  const stillShipped = LIVE_MISSING_PEERS.filter((name) => ship.has(name))
  // They must stay OUT of the dependency-only ship set. If a future builder
  // starts shipping them, the exclusion list still keeps a single copy in the zip.
  void stillShipped

  let yml = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  const unpackBody = asarUnpackEntries().join('\n')
  const excludeBody = fileExcludeEntries(exclude).join('\n')
  if (yml.includes(OLD_UNPACK_BEGIN) && !yml.includes(UNPACK_BEGIN)) {
    const migrated = replaceSentinel(yml, OLD_UNPACK_BEGIN, OLD_UNPACK_END, UNPACK_BEGIN, UNPACK_END, unpackBody)
    if (!migrated) throw new Error('electron-builder.yml unpack sentinel is malformed')
    yml = migrated
  }
  const unpacked = replaceSentinel(yml, UNPACK_BEGIN, UNPACK_END, UNPACK_BEGIN, UNPACK_END, unpackBody)
  if (!unpacked) throw new Error('electron-builder.yml is missing the install-layout-unpack sentinel')
  yml = unpacked
  if (!yml.includes(EXCLUDE_BEGIN)) {
    const anchor = '\nelectronLanguages:'
    const at = yml.indexOf(anchor)
    if (at < 0) throw new Error('electron-builder.yml is missing electronLanguages')
    yml = `${yml.slice(0, at)}\n${EXCLUDE_BEGIN}\n${excludeBody}\n${EXCLUDE_END}\n${yml.slice(at)}`
  } else {
    const excluded = replaceSentinel(yml, EXCLUDE_BEGIN, EXCLUDE_END, EXCLUDE_BEGIN, EXCLUDE_END, excludeBody)
    if (!excluded) throw new Error('electron-builder.yml exclude sentinel is malformed')
    yml = excluded
  }
  writeFileSync(join(root, 'electron-builder.yml'), yml)
  return {
    ship: ship.size,
    archive: archive.size,
    exclude: exclude.length,
    peersOutsideShip: LIVE_MISSING_PEERS.filter((name) => !ship.has(name)),
  }
}

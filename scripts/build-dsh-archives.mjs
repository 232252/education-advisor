// Pack the stock-node DSH closure and the connection-center plugin into
// STORE zips. NSIS writes one file each; the app extracts them under userData.
//
// 一个文件带不带,规则只有一份:scripts/lib/runtime-archive.mjs。
// @deepseek-ai packages keep only the runtime dirs (package.json, lib, dist,
// locale, assets, cordis.patch.yml, …), the same idea as
// csthinker/deepseek-harness-desktop scripts/build-server.mjs. Other packages
// are copied as real files (symlink targets followed) minus tests, source
// maps, and readmes. Peer-only packages such as dsh-scope are included even
// though electron-builder will not. batch224 起,开发与调试文件对所有包一律
// 不带:source map、类型声明、.ts 源码、@deepseek-ai/* 包根的 docs/ —— 裁之前
// 先过一道导入守卫(assertImportsResolve),裁完每类裁了多少打进日志。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { LIVE_MISSING_PEERS, hostRuntimePackages, uiRowsDisabledByArchive } from './lib/install-layout.mjs'
import {
  RUNTIME_ZIP_MAX_BYTES,
  evaluateRuntimeArchive,
  evaluateStoreMethod,
  logInventory,
} from './lib/pack-budget.mjs'
import { findBrokenImports, summarizeDropped, walkRuntimeFiles } from './lib/runtime-archive.mjs'
import { firstZipMethod, listZipEntries, writeStoreZip } from './lib/store-zip.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** 连接中心插件整棵树(含它自己的 node_modules)打成一个 zip,规则按「别的包」那一套走。 */
const DSH_IM_PACKAGE = '@xmanrui/dsh-im'

function fail(msg) {
  console.error(`[build-dsh-archives] ${msg}`)
  process.exit(1)
}

/** 一个包里随归档走的条目(归档名 = node_modules/<包>/<相对路径>)与被裁掉的。 */
export function collectPackageEntries(root, packageName) {
  const dir = join(root, 'node_modules', ...packageName.split('/'))
  if (!existsSync(join(dir, 'package.json'))) return { kept: [], dropped: [] }
  return collectTree(dir, `node_modules/${packageName}`, packageName)
}

function collectTree(dir, prefix, packageName) {
  const { kept, dropped } = walkRuntimeFiles(dir, packageName)
  const name = (rel) => (prefix ? `${prefix}/${rel}` : rel)
  return {
    kept: kept.map((file) => ({ name: name(file.rel), abs: file.abs, mode: file.mode })),
    dropped: dropped.map((file) => ({ name: name(file.rel), kind: file.kind, bytes: file.bytes })),
  }
}

/**
 * 裁剪的内容级守卫:随包的 JS / JSON 文件里,有没有哪个相对导入「裁剪前就只有 .ts 源码这一个
 * 解析目标」。有就点名退出 —— 否则那个包会在教师机上加载即崩,而打包时什么提示都没有。
 * files 给裁剪前的全量(留下的带 abs、裁掉的只带名字),守卫才知道某个导入「本来能落到哪」。
 */
function assertImportsResolve(label, collected) {
  const kept = new Set(collected.kept.map((entry) => entry.name))
  const broken = findBrokenImports({
    files: [
      ...collected.kept.map((entry) => ({ name: entry.name, abs: entry.abs })),
      ...collected.dropped.map((entry) => ({ name: entry.name })),
    ],
    isKept: (name) => kept.has(name),
    read: (abs) => readFileSync(abs, 'utf8'),
  })
  if (broken.length === 0) return
  fail(
    `${label}:裁剪会让 ${broken.length} 处相对导入失去目标(目标只剩 .ts 源码,而 Node 23.6 起能直接加载 .ts)。` +
      '要么这个包的源码不能裁,要么规则把它的运行文件当成开发文件了:\n' +
      broken.map((item) => `  ${item.importer} → ${item.specifier}(只有 ${item.only})`).join('\n'),
  )
}

/** 「裁掉了什么」的一行汇总,每次打包都打出来:某一类突然变大就看得见。 */
function describeDropped(collected) {
  const summary = summarizeDropped(collected.dropped)
  if (summary.length === 0) return '无'
  return summary
    .map(([kind, row]) => `${kind} ${row.files} 个 / ${(row.bytes / 1024 / 1024).toFixed(1)}MB`)
    .join('、')
}

function readLock() {
  return JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'))
}

function sha256File(path) {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

function writeZip(entries, outPath) {
  if (entries.length > 0xffff) fail(`${outPath} has ${entries.length} files (classic zip limit)`)
  const payload = entries.map((entry) => ({
    name: entry.name,
    data: readFileSync(entry.abs ?? entry.dataPath),
    mode: entry.mode,
  }))
  mkdirSync(dirname(outPath), { recursive: true })
  writeStoreZip(outPath, payload)
}

function stageImDeps() {
  const marker = join(ROOT, 'vendor', 'dsh-im', 'node_modules', 'qrcode', 'package.json')
  if (existsSync(marker)) return
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts', 'stage-dsh-im-deps.mjs')], {
    stdio: 'inherit',
  })
  if (result.status !== 0) fail('stage-dsh-im-deps failed')
}

function buildRuntimeZip() {
  const lock = readLock()
  const names = [...hostRuntimePackages(lock)].sort()
  const collected = { kept: [], dropped: [] }
  const packed = []
  const missingRequired = []
  for (const name of names) {
    const part = collectPackageEntries(ROOT, name)
    if (part.kept.length === 0) {
      if (LIVE_MISSING_PEERS.includes(name)) missingRequired.push(name)
      continue
    }
    collected.kept.push(...part.kept)
    collected.dropped.push(...part.dropped)
    packed.push(name)
  }
  if (missingRequired.length > 0) {
    fail(`required peer packages are not on disk: ${missingRequired.join(', ')}`)
  }
  const entries = collected.kept
  assertImportsResolve('dsh-runtime.zip', collected)
  const outDir = join(ROOT, 'build', 'dsh-runtime')
  const asset = 'dsh-runtime.zip'
  const outPath = join(outDir, asset)
  writeZip(entries, outPath)
  const namesInZip = new Set(listZipEntries(outPath))
  for (const peer of LIVE_MISSING_PEERS) {
    const marker = `node_modules/${peer}/package.json`
    if (!namesInZip.has(marker)) fail(`runtime zip is missing ${marker}`)
  }
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  // 官方界面包只留宿主例外(install-layout):归档里没有的那些,web profile 里对应的行要停用。
  // 行 id 记在清单里,连接中心宿主启动时据此生成 --patch(src/main/services/dsh/im-host-ui.ts)
  const uiRowsDisabled = uiRowsDisabledByArchive(lock)
  const manifest = {
    asset,
    sha256: sha256File(outPath),
    bytes: statSync(outPath).size,
    version,
    files: entries.length,
    packages: packed,
    uiRowsDisabled,
  }
  writeFileSync(join(ROOT, 'config', 'dsh-runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const method = firstZipMethod(outPath)
  logInventory('prepackage', [
    {
      label: 'dsh-runtime.zip',
      bytes: manifest.bytes,
      limit: RUNTIME_ZIP_MAX_BYTES,
      extra: `method=${method} packages=${packed.length} files=${entries.length} uiRowsDisabled=${uiRowsDisabled.length} dropped=${collected.dropped.length}`,
    },
  ])
  const verdict = evaluateRuntimeArchive({ bytes: manifest.bytes, entries: namesInZip, method })
  if (!verdict.ok) fail(verdict.failures.join('; '))
  console.log(
    `[build-dsh-archives] dsh-runtime ${packed.length} packages / ${entries.length} files / ${(manifest.bytes / 1024 / 1024).toFixed(1)}MB store; 官方界面行停用 ${uiRowsDisabled.length} 条; 不带开发文件: ${describeDropped(collected)}`,
  )
}

function buildImZip() {
  stageImDeps()
  const src = join(ROOT, 'vendor', 'dsh-im')
  if (!existsSync(join(src, 'package.json'))) fail(`missing ${src}`)
  const collected = collectTree(src, '', DSH_IM_PACKAGE)
  const entries = collected.kept
  assertImportsResolve('dsh-im.zip', collected)
  const outDir = join(ROOT, 'build', 'dsh-im')
  const asset = 'dsh-im.zip'
  const outPath = join(outDir, asset)
  writeZip(entries, outPath)
  const namesInZip = new Set(listZipEntries(outPath))
  if (!namesInZip.has('package.json')) fail('dsh-im zip is missing package.json')
  if (!namesInZip.has('node_modules/qrcode/package.json')) {
    fail('dsh-im zip is missing node_modules/qrcode/package.json')
  }
  if (!namesInZip.has('integrations/eaa-panel/package.json')) {
    fail('dsh-im zip is missing integrations/eaa-panel/package.json')
  }
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  const manifest = {
    asset,
    sha256: sha256File(outPath),
    bytes: statSync(outPath).size,
    version,
    files: entries.length,
  }
  writeFileSync(join(ROOT, 'config', 'dsh-im.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const method = firstZipMethod(outPath)
  logInventory('prepackage', [
    {
      label: 'dsh-im.zip',
      bytes: manifest.bytes,
      extra: `method=${method} files=${entries.length} dropped=${collected.dropped.length}`,
    },
  ])
  const verdict = evaluateStoreMethod('dsh-im.zip', method)
  if (!verdict.ok) fail(verdict.failures.join('; '))
  console.log(
    `[build-dsh-archives] dsh-im ${entries.length} files / ${(manifest.bytes / 1024 / 1024).toFixed(1)}MB store; 不带开发文件: ${describeDropped(collected)}`,
  )
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  return fileURLToPath(import.meta.url) === resolve(entry)
}

if (isDirectRun()) {
  buildRuntimeZip()
  buildImZip()
}

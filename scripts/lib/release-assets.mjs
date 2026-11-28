// =============================================================
// 发布资产整理(batch213)
//
// 缺陷形态:mac 的 x64、arm64 是两个构建任务,各产出一份 latest-mac.yml;发布任务把它们连同
// 其它产物一起交给上传动作,动作按文件名建资产 —— 同名就是同一个资产,先删旧的再传新的。
// 两路并发时一路撞 404(v3.3.7-beta.9 因此少了 latest-mac.yml),没撞上时谁后传谁赢也是随机的。
//
// 做法:上传前先把要发布的文件平铺到一个目录(artifacts/stage/),目标名就是资产名,天然唯一;
// 同名的更新描述(latest*.yml)合并成一份 —— electron-updater 的 MacUpdater 自己按架构挑文件
// (arm64 机器优先 arm64 文件,x64 机器排除 arm64 文件),所以一份描述同时列出两个架构才是对的。
//
// 契约:
//   - mergeUpdateInfo(docs):同一份描述的几个版本合成一个对象;
//   - stageReleaseAssets(artifactsDir, stageDir):收集要发布的文件,返回 { staged, merged };
//     同一个资产名来自两份不同的文件 → 抛错(更新描述除外,它们走合并)。
//   - 校验和不归它管:发布任务在平铺目录里生成(随后的步骤);这里每次都清空重建,
//     所以整理必须排在生成校验和之前。
// =============================================================

import { createHash } from 'node:crypto'
import { copyFileSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'
import { parse, stringify } from 'yaml'

/**
 * 要发布的安装包与差量更新用的 blockmap。
 * mac 的 zip 必须发:electron-updater 在 mac 上只从 zip 安装(找不到 zip 直接报错),dmg 是给人手动下载的。
 */
export const PUBLISH_SUFFIXES = ['.exe', '.dmg', '.zip', '.AppImage', '.deb', '.blockmap']
const INSTALLER = /\.(exe|dmg|AppImage|deb)$/
/** electron-builder 的更新描述文件 */
export const UPDATE_INFO = /^latest.*\.yml$/
/** 顶层这几个字段是「单文件时代的遗留」,读不到 files 的更新器会退回用它们 */
const SINGLE_FILE_FIELDS = ['path', 'sha512', 'sha2', 'size']

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * 合并同一份更新描述的几个版本。
 * @param {{ file: string, data: object }[]} docs 已解析的描述,按构建产物的顺序
 * @returns {object} 只有一份时原样返回
 */
export function mergeUpdateInfo(docs) {
  if (docs.length === 1) return docs[0].data
  const [first, ...rest] = docs
  const merged = { ...first.data }
  const files = []
  const seen = new Set()
  const addFiles = (list) => {
    for (const file of list ?? []) {
      const key = JSON.stringify(file)
      if (seen.has(key)) continue
      seen.add(key)
      files.push(file)
    }
  }
  addFiles(first.data.files)
  for (const { file, data } of rest) {
    if (data.version !== first.data.version) {
      throw new Error(
        ['同名的更新描述文件描述的不是同一个版本,不能合并:', `  ${data.version ?? '(无 version)'}  ${file}`, `  ${first.data.version ?? '(无 version)'}  ${first.file}`].join('\n'),
      )
    }
    addFiles(data.files)
    for (const [key, value] of Object.entries(data)) {
      if (key === 'files' || key === 'releaseDate' || SINGLE_FILE_FIELDS.includes(key)) continue
      if (!(key in merged) || !same(merged[key], value)) {
        throw new Error(`同名的更新描述文件字段不一致,不能合并: ${key}(${file} 与 ${first.file})`)
      }
    }
    if (typeof data.releaseDate === 'string' && data.releaseDate > (merged.releaseDate ?? '')) {
      merged.releaseDate = data.releaseDate
    }
  }
  merged.files = files
  // 遗留字段跟着第一个文件走(electron-builder 自己也是这么写的:path 就是它的 url)
  const head = files[0] ?? {}
  for (const field of SINGLE_FILE_FIELDS) {
    if (!(field in merged)) continue
    const value = field === 'path' ? head.url : head[field]
    if (value === undefined) delete merged[field]
    else merged[field] = value
  }
  return merged
}

/**
 * 把合并后的描述写成 YAML。时间戳加引号:更新器用的是 js-yaml,不加引号的 ISO 时间会被读成
 * Date 对象 —— electron-builder 自己写出来的就是带引号的字符串,合并后不能变类型。
 */
export function formatUpdateInfo(data) {
  return stringify(data, { lineWidth: 0 }).replace(/^(releaseDate): (\S.*)$/gm, (line, key, value) =>
    /^["']/.test(value) ? line : `${key}: '${value}'`,
  )
}

/** 纯字符码顺序:与运行机器的语言设置无关,本机与 CI 列出来的次序一致 */
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => byName(a.name, b.name))
    .flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : []))

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

/** 内容不同才算撞名(大小不同直接算;相同再比摘要 —— 只在撞名时才读整个文件) */
const differs = (a, b) => {
  const sizeA = statSync(a).size
  if (sizeA !== statSync(b).size) return true
  return sizeA > 0 && digest(a) !== digest(b)
}

/** 硬链接省一遍复制(安装包单个 300 MB);跨设备时退回复制 */
const place = (source, target) => {
  try {
    linkSync(source, target)
  } catch {
    copyFileSync(source, target)
  }
}

/**
 * 把要发布的文件平铺到 stageDir:目标名 = 资产名。
 * @param {string} artifactsDir download-artifact 落盘的目录
 * @param {string} [stageDir] 默认 artifacts/stage,先清空再写(重跑幂等)
 * @returns {{ staged: { name: string, source: string, bytes: number }[], merged: string[] }}
 */
export function stageReleaseAssets(artifactsDir, stageDir = join(artifactsDir, 'stage')) {
  const posix = (file) => relative(artifactsDir, file).split(sep).join('/')
  /** @type {Map<string, string[]>} 资产名 → 来源文件 */
  const found = new Map()
  const add = (file) => found.set(basename(file), [...(found.get(basename(file)) ?? []), file])

  const dirs = statSync(artifactsDir, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(artifactsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('installer-'))
        .map((entry) => join(artifactsDir, entry.name))
        .sort(byName)
    : []
  for (const dir of dirs) {
    for (const file of walk(dir)) {
      const name = basename(file)
      if (PUBLISH_SUFFIXES.some((suffix) => name.endsWith(suffix)) || UPDATE_INFO.test(name)) add(file)
    }
  }
  const officeKit = join(artifactsDir, 'office-kit')
  if (statSync(officeKit, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(officeKit).sort()) {
      if (name.endsWith('.zip')) add(join(officeKit, name))
    }
  }
  if (![...found.keys()].some((name) => INSTALLER.test(name))) {
    throw new Error(`在 ${artifactsDir} 下没找到安装包(installer-*/…/*.exe|dmg|AppImage|deb)`)
  }

  /** @type {{ name: string, source: string, file?: string, text?: string }[]} */
  const staged = []
  const merged = []
  for (const [name, sources] of [...found.entries()].sort(([a], [b]) => byName(a, b))) {
    if (UPDATE_INFO.test(name)) {
      // 只有一份就原样搬(不重新序列化,electron-builder 写的是什么就是什么);多份才合并
      if (sources.length === 1) {
        staged.push({ name, source: posix(sources[0]), file: sources[0] })
        continue
      }
      const data = mergeUpdateInfo(sources.map((file) => ({ file: posix(file), data: parse(readFileSync(file, 'utf8')) })))
      staged.push({ name, source: sources.map(posix).join(' + '), text: formatUpdateInfo(data) })
      merged.push(name)
      continue
    }
    const clash = sources.find((file) => file !== sources[0] && differs(file, sources[0]))
    if (clash) {
      throw new Error(
        ['同一个资产名来自不同的文件,后传的会覆盖先传的:', `  ${name}`, ...sources.map((file) => `  ${posix(file)}`)].join('\n'),
      )
    }
    staged.push({ name, source: posix(sources[0]), file: sources[0] })
  }

  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
  for (const item of staged) {
    const target = join(stageDir, item.name)
    if (item.text !== undefined) writeFileSync(target, item.text)
    else place(item.file, target)
  }
  return {
    staged: staged.map(({ name, source }) => ({ name, source, bytes: statSync(join(stageDir, name)).size })),
    merged,
  }
}

// dist/main 的残留产物回收与守卫。
//
// 为什么需要:vite.config.main.ts 与 preload 共用 dist/main,只能 emptyOutDir:false。
// 带内容哈希的 chunk(identify-papers-<hash>.cjs 等)每构建一次就新增一份,上一份既没有
// 入口引用也没有人删。复用工作区的机器上这些死文件会被原样打进安装包(2026-11-28 本地
// dist/main 积到 205 个文件 / 41.65 MiB,Setup.exe 373.4MB,超出 310,000,000 字节预算)。
//
// 判定只看产物自身,不依赖 bundler 的内部状态:
//   live 集 = 从入口(index.cjs / preload.cjs)出发,沿产物里的同目录相对引用
//             ["']./NAME["'] 与 sourceMappingURL=NAME 可达的闭包;
//   孤儿    = 目录下直接的常规文件里,后缀属于构建产物(.cjs/.mjs/.js/.map)却不在 live 集的;
//   其余    = 不在回收范围的条目(别的后缀、子目录、链接),一律不碰。
// 一个入口都找不到、或有产物读不出来时,是「无法判定」——绝不能当成「全是孤儿」。
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const MAIN_OUTDIR_ENTRIES = ['index.cjs', 'preload.cjs']
export const COLLECTABLE_EXTENSIONS = ['.cjs', '.mjs', '.js', '.map']
// 孤儿必须不晚于最新的 live 产物;比它还新的文件是别的构建正在写,不动。
const MTIME_SLACK_MS = 1000

const REFERENCE_RE = /(["'])\.\/([\w.-]+\.(?:cjs|mjs|js|map))\1/g
const SOURCEMAP_RE = /sourceMappingURL=([\w.-]+\.map)\b/

function hasCollectableExtension(name, extensions) {
  return extensions.some((extension) => name.endsWith(extension))
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** 从 dir 的入口出发求 live 闭包;只认目录下的常规文件,其余条目原样记在 kept 里。 */
export function collectLiveFiles(dir, { entries = MAIN_OUTDIR_ENTRIES, extensions = COLLECTABLE_EXTENSIONS } = {}) {
  const candidates = new Map()
  const kept = []
  let exists = true
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!hasCollectableExtension(entry.name, extensions) || !entry.isFile()) {
        kept.push(entry.name)
        continue
      }
      const stat = statSync(join(dir, entry.name))
      candidates.set(entry.name, { bytes: stat.size, mtimeMs: stat.mtimeMs })
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    exists = false
  }
  const entriesPresent = entries.filter((name) => candidates.has(name))
  const live = new Set()
  const unreadable = []
  const queue = [...entriesPresent]
  while (queue.length > 0) {
    const name = queue.pop()
    if (live.has(name)) continue
    live.add(name)
    const text = readText(join(dir, name))
    if (text === null) {
      unreadable.push(name)
      continue
    }
    const references = new Set()
    for (const match of text.matchAll(REFERENCE_RE)) references.add(match[2])
    const sourceMap = text.match(SOURCEMAP_RE)
    if (sourceMap) references.add(sourceMap[1])
    for (const reference of references) {
      if (candidates.has(reference) && !live.has(reference)) queue.push(reference)
    }
  }
  return { exists, entriesPresent, live: [...live].sort(), unreadable: unreadable.sort(), candidates, kept: kept.sort() }
}

/** 门禁视角:哪些是孤儿。ok 仅当目录存在、入口可读、且一个孤儿都没有。 */
export function findOrphanFiles(dir, opts = {}) {
  const scanned = collectLiveFiles(dir, opts)
  const undecidable = !scanned.exists || scanned.entriesPresent.length === 0 || scanned.unreadable.length > 0
  const orphans = []
  if (!undecidable) {
    for (const [name, meta] of scanned.candidates) {
      if (!scanned.live.includes(name)) orphans.push({ name, bytes: meta.bytes, mtimeMs: meta.mtimeMs })
    }
  }
  const newestLiveMs = Math.max(-Infinity, ...scanned.live.map((name) => scanned.candidates.get(name).mtimeMs))
  return {
    dir,
    exists: scanned.exists,
    undecidable,
    entriesPresent: scanned.entriesPresent,
    live: scanned.live,
    unreadable: scanned.unreadable,
    files: [...scanned.candidates.keys()].sort(),
    newestLiveMs,
    orphans,
    orphanBytes: orphans.reduce((sum, orphan) => sum + orphan.bytes, 0),
    kept: scanned.kept,
    ok: !undecidable && orphans.length === 0,
  }
}

/** 回收视角:把孤儿删掉。无法判定时什么都不动;比所有 live 产物都新的孤儿留给门禁。 */
export function collectOrphans(dir, { remove = rmSync, ...opts } = {}) {
  const report = findOrphanFiles(dir, opts)
  const removed = []
  const skipped = []
  const errors = []
  if (!report.undecidable) {
    for (const orphan of report.orphans) {
      if (orphan.mtimeMs > report.newestLiveMs + MTIME_SLACK_MS) {
        skipped.push(orphan.name)
        continue
      }
      try {
        remove(join(dir, orphan.name))
        removed.push({ name: orphan.name, bytes: orphan.bytes })
      } catch (error) {
        errors.push(`${orphan.name}: ${error.code ?? error.message}`)
      }
    }
  }
  return { ...report, removed, skipped, errors }
}

/** 给命令行守卫用:四种结局 → 退出码与要打印的行(0 通过 / 1 有孤儿或无法判定 / 2 目录不存在)。 */
export function formatOrphanReport(result) {
  if (!result.exists) {
    return { code: 2, lines: ['[dist-orphans] dist/main 不存在 — 先 npm run build'] }
  }
  if (result.undecidable) {
    if (result.unreadable.length > 0) {
      return {
        code: 1,
        lines: [
          '[dist-orphans] FAIL — dist/main 里有产物读不出来,引用关系未知,无法判定哪些是上一次构建的残留:',
          ...result.unreadable.map((name) => `  - ${name}`),
          '  关掉占用它的进程后重新 npm run build;不要带着它打包。',
        ],
      }
    }
    return {
      code: 1,
      lines: [
        `[dist-orphans] FAIL — dist/main 里没有入口 ${MAIN_OUTDIR_ENTRIES.join(' / ')},无法判定哪些是上一次构建的残留:`,
        ...[...result.files, ...result.kept].sort().map((name) => `  - ${name}`),
        '  先 npm run build;不要带着它打包。',
      ],
    }
  }
  if (result.orphans.length > 0) {
    return {
      code: 1,
      lines: [
        `[dist-orphans] FAIL — dist/main 有 ${result.orphans.length} 个孤儿产物(${result.orphanBytes} 字节),没有任何入口引用它们,打包会把上一次构建的残留一起带上:`,
        ...result.orphans.map((orphan) => `  - ${orphan.name} (${orphan.bytes} 字节)`),
        '  重新 npm run build 会自动回收它们。',
      ],
    }
  }
  return { code: 0, lines: [`[dist-orphans] PASS — ${result.live.length} 个产物全部从入口可达,没有残留`] }
}

// =============================================================
// scripts/lib/runtime-archive.mjs
//
// 运行时归档(dsh-runtime.zip / dsh-im.zip)里「一个包内的相对路径带不带」的唯一规则,
// 以及裁剪的内容级守卫。
//
// 为什么要有它(batch224):build-dsh-archives 此前对 @deepseek-ai/* 按顶层目录整份拷贝
// (package.json、lib、dist、docs…),「剔掉 source map / 类型声明 / README」那一套只对别的包
// 生效;别的包自己也还带着 .ts 源码(模型 SDK 的 src/)。dsh 0.2.2-rc.5 上量出来:
// @deepseek-ai/* 一族 72.4 MiB 里 source map 占 33.7 MB / 3,098 个文件、类型声明 5.3 MB /
// 1,574 个、开发者文档 docs/ 9.1 MB / 559 个 —— 教师机上没有代码读它们,而归档是 STORE
// (不压缩)的,文件数直接关系首启解压时间与安装后的磁盘占用。
//
// 规则:
//   - 结构规则(哪些顶层目录 / 哪个平台的文件算候选)照旧:见 isRuntimeCandidate;
//   - 开发与调试文件所有包同一套:*.map、类型声明、.ts/.tsx/.mts/.cts/.jsx 源码、.DS_Store;
//     包根的 README* / CHANGELOG* 不带,@deepseek-ai/* 另有包根的 docs/(上游发给开发者看的
//     文档,运行时代码不读 —— 升级后要复核,见 findBrokenImports 的说明);
//   - package.json 永远带(有代码靠 require.resolve('<包>/package.json>') 探测包在不在);
//   - 许可证留(合规)。README 的深度规则两族不同、都照旧:@deepseek-ai/* 只动包根的
//     (技能 / 参考资料目录里的 README 可能是写给模型看的),别的包任何深度的都剔。
//
// 守卫:
//   - findBrokenImports:裁之前看每个随包 JS / JSON 文件的相对导入,哪一个「裁剪前就只有
//     .ts 源码这一个解析目标」就点名报错。Node 23.6 起默认支持直接加载 .ts(类型剥离),
//     所以「只带 .ts 不带 .js」的包是真会跑的;把它的 .ts 裁掉就是加载即崩。拿不到目标
//     (动态拼接的路径、可选依赖)不算 —— 这道守卫只回答「是不是裁剪裁坏的」;
//   - junkInArchive:产物级核对(verify:dsh --dist),归档里不许再出现这几类文件。
// =============================================================

import { lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** @deepseek-ai/* 包里算候选的顶层条目(上游 package.json 的 files 之外、运行时会用到的目录)。 */
const DEEPSEEK_TOP = new Set([
  'package.json',
  'lib',
  'dist',
  'bin',
  'bin.js',
  'assets',
  'skills',
  'locale',
  'config',
  'cordis.patch.yml',
  'docs',
  'icon.svg',
  'references',
  'presets',
  'runtime',
  'prebuilds.json',
  'prebuilds',
])

const DECLARATION = /\.d\.[cm]?ts$/i
/** .ts / .tsx / .mts / .cts / .jsx(类型声明先由 DECLARATION 判掉,不会落到这里) */
const TS_SOURCE = /\.(?:[cm]?tsx?|jsx)$/i
const JS_OR_JSON = /\.(?:[cm]?js|json)$/i
/** 测试文件不参与导入判定:没有运行时代码去加载它们(它们引用 .ts 源码是上游仓库里的写法)。 */
const TEST_FILE = /\.(?:test|spec)\.[cm]?js$/i
/** 相对路径的静态导入:from、import、import()、require()。模板字符串与拼接的路径抽不出来,不算。 */
const RELATIVE_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])(\.{1,2}\/[^'"\n]+?)\1/g

/** 只看结构:这个包的这条相对路径算不算候选(还不看它是不是开发文件)。 */
export function isRuntimeCandidate(packageName, rel) {
  if (!rel) return false
  const parts = rel.split('/')
  if (parts.includes('..')) return false
  if (packageName.startsWith('@deepseek-ai/')) {
    return DEEPSEEK_TOP.has(parts[0])
  }
  if (rel.includes('sharp-wasm32') || rel.includes('win32-arm64')) return false
  return !/(^|\/)(test|tests|__tests__|example|examples|__mocks__)(\/|$)/.test(rel)
}

/**
 * 归档条目按类别汇总(打包日志用):{ kind: { files, bytes } }。
 * @param {{ kind: string, bytes: number }[]} dropped
 */
export function summarizeDropped(dropped) {
  const byKind = new Map()
  for (const item of dropped) {
    const row = byKind.get(item.kind) ?? { files: 0, bytes: 0 }
    row.files += 1
    row.bytes += item.bytes
    byKind.set(item.kind, row)
  }
  return [...byKind].sort((a, b) => b[1].bytes - a[1].bytes)
}

/**
 * 开发与调试文件的类别;运行时文件返回 null。
 * @returns {'sourcemap' | 'types' | 'source' | 'docs' | 'readme' | 'junk' | null}
 */
export function junkKind(packageName, rel) {
  if (/\.map$/i.test(rel)) return 'sourcemap'
  if (DECLARATION.test(rel)) return 'types'
  if (TS_SOURCE.test(rel)) return 'source'
  if (packageName.startsWith('@deepseek-ai/') && (rel === 'docs' || rel.startsWith('docs/'))) {
    return 'docs'
  }
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  if (/^(README|CHANGELOG)/i.test(base)) {
    // @deepseek-ai/* 只动包根的:技能 / 参考资料目录里的 README 可能是写给模型看的;别的包照旧(任何深度)
    if (!packageName.startsWith('@deepseek-ai/') || !rel.includes('/')) return 'readme'
  }
  if (base === '.DS_Store') return 'junk'
  return null
}

/** 归档里带不带这个文件。 */
export function isRuntimeArchivePath(packageName, rel) {
  if (!rel) return false
  if (rel === 'package.json') return true
  return isRuntimeCandidate(packageName, rel) && junkKind(packageName, rel) === null
}

/**
 * 走一个目录树,按规则分成「留下的」与「裁掉的」。符号链接跟着目标走(与此前一致:
 * pnpm 布局下包目录本身可能就是链接)。被裁掉的只留名字、类别、字节数 —— 打日志、
 * 以及给 findBrokenImports 当「裁剪前的全量」。
 * @param {string} dir 包目录(绝对路径)
 * @param {string} packageName
 * @returns {{ kept: { rel: string, abs: string, mode: number }[], dropped: { rel: string, kind: string, bytes: number }[] }}
 */
export function walkRuntimeFiles(dir, packageName) {
  const kept = []
  const dropped = []
  const walk = (at, rel) => {
    let names
    try {
      names = readdirSync(at)
    } catch {
      return
    }
    for (const name of names) {
      const abs = join(at, name)
      const next = rel ? `${rel}/${name}` : name
      if (!isRuntimeCandidate(packageName, next)) continue
      let st
      try {
        st = lstatSync(abs)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) {
        let target
        try {
          target = statSync(abs)
        } catch {
          continue
        }
        if (target.isDirectory()) walk(abs, next)
        else if (target.isFile()) take(next, abs, target)
        continue
      }
      if (st.isDirectory()) walk(abs, next)
      else if (st.isFile()) take(next, abs, st)
    }
  }
  const take = (rel, abs, st) => {
    const kind = junkKind(packageName, rel)
    if (kind) dropped.push({ rel, kind, bytes: st.size })
    else kept.push({ rel, abs, mode: st.mode & 0o111 ? st.mode : 0o644 })
  }
  walk(dir, '')
  return { kept, dropped }
}

/** 代码里相对路径的静态导入目标(保持出现顺序)。 */
export function relativeImportSpecifiers(code) {
  const out = []
  for (const match of code.matchAll(RELATIVE_SPECIFIER)) out.push(match[2])
  return out
}

const isTsSource = (name) => TS_SOURCE.test(name) && !DECLARATION.test(name)

/** 归一化归档内的 posix 路径(消掉 ./ 与 ../)。 */
function normalizePosix(path) {
  const out = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/**
 * 一条相对导入在 Node 里可能落到的文件(含 CJS 的补后缀、目录的 index、以及类型剥离 / 后缀改写
 * 之后的 .ts 候选)。不保证都存在,由调用方与全量清单求交。
 */
export function resolveCandidates(importerDir, spec) {
  const base = normalizePosix(`${importerDir}/${spec}`)
  const hit = /(?:^|\/)([^/]*)(\.[A-Za-z0-9]+)$/.exec(spec)
  const ext = hit ? hit[2].toLowerCase() : ''
  if (ext === '') {
    const out = []
    for (const suffix of ['', '.js', '.json', '.node', '.ts', '.tsx', '.mts', '.cts']) out.push(base + suffix)
    for (const suffix of ['.js', '.json', '.node', '.ts', '.tsx', '.mts', '.cts']) out.push(`${base}/index${suffix}`)
    out.push(`${base}/package.json`)
    return out
  }
  if (ext === '.js') return [base, `${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`]
  if (ext === '.mjs') return [base, `${base.slice(0, -4)}.mts`]
  if (ext === '.cjs') return [base, `${base.slice(0, -4)}.cts`]
  return [base]
}

/**
 * 裁剪之后会「只剩 .ts 源码这一个解析目标」的相对导入。
 * @param {{ files: { name: string, abs?: string }[], isKept: (name: string) => boolean, read: (abs: string) => string }} opts
 *   files 是裁剪前的全量(含会被裁掉的),这样才知道某个导入「本来能落到哪」;
 *   isKept 是裁剪规则;read 按文件读内容(只读随包的 JS / JSON)。
 * @returns {{ importer: string, specifier: string, only: string }[]}
 */
export function findBrokenImports({ files, isKept, read }) {
  const all = new Set(files.map((file) => file.name))
  const broken = []
  for (const file of files) {
    if (!JS_OR_JSON.test(file.name) || TEST_FILE.test(file.name) || !isKept(file.name)) continue
    const dir = file.name.slice(0, file.name.lastIndexOf('/'))
    for (const spec of relativeImportSpecifiers(read(file.abs))) {
      const existing = resolveCandidates(dir, spec).filter((name) => all.has(name))
      if (existing.length === 0) continue
      if (existing.some((name) => !isTsSource(name))) continue
      const only = existing.length === 1 ? existing[0] : `${existing[0]}(或同目录的其它 .ts)`
      broken.push({ importer: file.name, specifier: spec, only })
    }
  }
  return broken
}

/**
 * 归档清单里的开发文件(产物级核对用)。
 * @param {string[]} names 归档条目名(node_modules/<包>/<相对路径>)
 * @returns {{ kind: string, name: string, package: string }[]}
 */
export function junkInArchive(names) {
  const out = []
  for (const name of names) {
    const hit = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/.exec(name)
    const pkg = hit ? hit[1] : ''
    const rel = hit ? hit[2] : name
    if (rel === 'package.json') continue
    const kind = junkKind(pkg, rel)
    if (kind) out.push({ kind, name, package: pkg })
  }
  return out
}

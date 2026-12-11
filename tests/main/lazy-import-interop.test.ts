// =============================================================
// batch 243 — 懒加载的外部包:源码里从它的命名空间上读的名字,真实运行时真的拿得到
//
// 缺陷形态:把一个包从顶层 import 改成函数体内 await import('包名') 之后,原来的 `import { x } from '包名'`
// 变成从命名空间上读 x。可原生 import() 加载 CJS 包时,具名导出是 Node 靠静态分析认出来的,认不出的名字在
// 命名空间上就是 undefined。2026-11-29 实测(Electron 45):(await import('electron-updater')).autoUpdater 是
// undefined —— autoUpdater 是个按平台惰性构造的 getter,静态分析认不出;module.exports(命名空间上的 default)
// 才拿得到。而单测里 vi.mock('electron-updater', () => ({ autoUpdater })) 的工厂返回什么名字,用例里就拿得到
// 什么名字,85 个用例全绿,真实应用里「下载并安装」会直接抛 setFeedURL of undefined。
//
// 契约:
//   1. src/main 里每一处动态 import 的外部包都必须登记在 LAZY_IMPORTS 里(按包名;类型位置的 import('x').T 不算);
//   2. 登记的名字 + 扫描源码自动认出来的名字,在原生 import() 的命名空间上都不许是 undefined;
//   3. 具名导出认不出、源码改从 module.exports(命名空间上的 default)上读的名字,在 viaDefault 里写明,
//      核对它真的挂在 default 上。
//
// 为什么开子进程量:vitest 自己加载 node_modules 里的 CJS 包时,给回的命名空间带着 module.exports 上的全部
// 属性(2026-11-29 实测:在本进程里 import('electron-updater') 读 autoUpdater 会触发那个 getter),与 Electron
// 里 Node 原生 import() 的判定不是一回事,在本进程里量不出「具名导出认不出」。
// =============================================================

import { execFile } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../../scripts/lib/test-temp-hygiene.mjs'

const ROOT = join(import.meta.dirname, '..', '..')
const MAIN = join(ROOT, 'src', 'main')

interface LazyImport {
  /** 源码里从命名空间上直接读的名字(扫描还会把认出来的并进来) */
  names: string[]
  /** 具名导出拿不到、源码改从 module.exports(命名空间上的 default)上读的名字 */
  viaDefault?: string[]
}

const LAZY_IMPORTS: Record<string, LazyImport> = {
  'electron-updater': { names: [], viaDefault: ['autoUpdater'] },
  '@larksuiteoapi/node-sdk': { names: ['Domain', 'EventDispatcher', 'LoggerLevel', 'Client', 'AppType', 'WSClient'] },
  nodemailer: { names: ['createTransport'] },
  imapflow: { names: ['ImapFlow'] },
  mqtt: { names: ['connect'] },
  '@napi-rs/canvas': { names: ['loadImage', 'createCanvas'] },
  mammoth: { names: [], viaDefault: ['extractRawText'] },
  ws: { names: ['default'] },
  yaml: { names: ['parse'] },
  xlsx: { names: [] },
  'pdfjs-dist/legacy/build/pdf.mjs': { names: [] },
  // tiff-decoder 是 import().then((mod) => mod.default) 的写法, 扫描认不出读的名字, 手写在这里
  sharp: { names: ['default'] },
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.ts$/.test(name) ? [full] : []
  })
}

/** 相对路径、Node 内置模块、Electron 内置模块、路径别名都不是 npm 包 */
function isExternalPackage(specifier: string): boolean {
  return !/^(?:\.|\/|node:|electron$|@(?:shared|main|renderer)\/)/.test(specifier)
}

interface LazySite {
  file: string
  line: number
  pkg: string
  /** 接住 import() 结果的变量名(const x = await import('包') / x = (await import('包')) as …) */
  receiver: string | null
  /** 直接解构出来的名字(const { a, b: c } = await import('包') → a、b) */
  destructured: string[]
  /** import() 之后紧跟 .default:接住的变量是 module.exports,不是命名空间 */
  viaDefault: boolean
}

/**
 * 扫出一份源码(先去注释)里的动态 import。前面是 typeof 的、或者既没有 await 后面又紧跟「.名字」的,是类型
 * 位置(import('x').T),不算。
 */
function findLazySites(file: string): LazySite[] {
  const text = stripComments(readFileSync(file, 'utf8'))
  const sites: LazySite[] = []
  for (const match of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const pkg = match[1]
    if (!isExternalPackage(pkg)) continue
    const before = text.slice(0, match.index)
    const after = text.slice(match.index + match[0].length)
    const keyword = before.match(/\b(await|typeof)\s*$/)?.[1]
    const member = after.match(/^\s*\)?\s*\.(\w+)/)?.[1]
    if (keyword === 'typeof' || (keyword === undefined && member !== undefined && !/^then$|^catch$|^finally$/.test(member))) {
      continue
    }
    const receiver = before.match(/(\w+)\s*=\s*\(?\s*await\s+$/)?.[1] ?? null
    const destructure = before.match(/\{([^{}]+)\}\s*=\s*await\s+$/)
    sites.push({
      file: relative(MAIN, file).replaceAll('\\', '/'),
      line: before.split('\n').length,
      pkg,
      receiver,
      destructured: destructure ? destructure[1].split(',').map((name) => name.trim().split(':')[0].trim()) : [],
      viaDefault: member === 'default',
    })
  }
  return sites
}

function allSites(): LazySite[] {
  return sourceFiles(MAIN).flatMap(findLazySites)
}

/** 接住 import() 结果的变量,之后在同一个文件里读了它哪些成员(x.name / x?.name / x['name']) */
function membersRead(file: string, receiver: string, line: number): string[] {
  const rest = stripComments(readFileSync(join(MAIN, file), 'utf8')).split('\n').slice(line).join('\n')
  const names = new Set<string>()
  for (const match of rest.matchAll(new RegExp(`\\b${receiver}\\??\\.([A-Za-z_]\\w*)`, 'g'))) names.add(match[1])
  for (const match of rest.matchAll(new RegExp(`\\b${receiver}\\[\\s*['"]([A-Za-z_]\\w*)['"]\\s*\\]`, 'g'))) {
    names.add(match[1])
  }
  return [...names]
}

interface ProbePlan {
  [pkg: string]: { names: string[]; viaDefault: string[] }
}
interface ProbeReport {
  [pkg: string]: {
    /** 名字 → typeof;拿不到的是 'undefined' */
    names: Record<string, string>
    defaultType: string
    /** 名字是否挂在 default 上(只问 in,不触发 getter) */
    onDefault: Record<string, boolean>
    error?: string
  }
}

const PROBE_MARKER = '@@probe@@'
const PROBE_SOURCE = [
  'const plan = JSON.parse(process.argv.at(-1))',
  'const report = {}',
  'for (const [pkg, { names, viaDefault }] of Object.entries(plan)) {',
  '  try {',
  '    const ns = await import(pkg)',
  '    report[pkg] = {',
  "      names: Object.fromEntries(names.map((name) => [name, ns[name] === undefined ? 'undefined' : typeof ns[name]])),",
  '      defaultType: typeof ns.default,',
  '      onDefault: Object.fromEntries(viaDefault.map((name) => [name, name in (ns.default ?? {})])),',
  '    }',
  '  } catch (err) {',
  "    report[pkg] = { names: {}, defaultType: 'undefined', onDefault: {}, error: String((err && err.message) || err) }",
  '  }',
  '}',
  `process.stdout.write(${JSON.stringify(`\n${PROBE_MARKER}`)} + JSON.stringify(report))`,
].join('\n')

/** 在一个干净的 Node 子进程里用原生 import() 逐个加载,报告每个名字拿不拿得到(计划走命令行参数,别走 stdin:execFile 不会关 stdin) */
async function nativeProbe(plan: ProbePlan): Promise<ProbeReport> {
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', PROBE_SOURCE, JSON.stringify(plan)], {
    cwd: ROOT,
    maxBuffer: 16 * 1024 * 1024,
  })
  return JSON.parse(stdout.slice(stdout.lastIndexOf(PROBE_MARKER) + PROBE_MARKER.length))
}

function planFor(entry: LazyImport, pkg: string): { names: string[]; viaDefault: string[] } {
  const names = new Set(entry.names)
  const viaDefault = new Set(entry.viaDefault ?? [])
  for (const site of allSites().filter((candidate) => candidate.pkg === pkg)) {
    const read = [...site.destructured, ...(site.receiver ? membersRead(site.file, site.receiver, site.line) : [])]
    for (const name of read) (site.viaDefault ? viaDefault : names).add(name)
  }
  return { names: [...names], viaDefault: [...viaDefault] }
}

const REPORT = nativeProbe(Object.fromEntries(Object.entries(LAZY_IMPORTS).map(([pkg, entry]) => [pkg, planFor(entry, pkg)])))

describe('懒加载的外部包:原生 import() 的命名空间上,源码里读的名字都拿得到', () => {
  it('src/main 里每一处动态 import 的外部包都登记在 LAZY_IMPORTS 里(新增加载点要登记,并写上读了哪些名字)', () => {
    const scanned = [...new Set(allSites().map((site) => site.pkg))].sort()
    expect(scanned).toEqual(Object.keys(LAZY_IMPORTS).sort())
  })

  it('扫描认得出现在所有的写法:每处要么接了变量、要么解构,不然读的名字就漏了(electron-updater 与 sharp 是 import().then() 的写法,走 default)', () => {
    // 这两处读的名字扫描不出来,所以要核对的名字在 LAZY_IMPORTS 里手写(下面逐包那一条会在干净的 Node 子进程里真的 import 一遍)
    const blind = allSites().filter((site) => !site.receiver && site.destructured.length === 0)
    expect(blind.map((site) => `${site.file} ${site.pkg}`)).toEqual([
      'services/grading/transcode/tiff-decoder.ts sharp',
      'services/updater-lazy.ts electron-updater',
    ])
  })

  it('前提:electron-updater 的 autoUpdater 在原生 import() 的命名空间上拿不到,只挂在 default(module.exports)上 —— 所以加载器走 default', async () => {
    const report = await nativeProbe({ 'electron-updater': { names: ['autoUpdater'], viaDefault: ['autoUpdater'] } })
    expect(report['electron-updater'].error).toBeUndefined()
    expect(report['electron-updater'].names.autoUpdater).toBe('undefined')
    expect(report['electron-updater'].onDefault.autoUpdater).toBe(true)
  })

  for (const pkg of Object.keys(LAZY_IMPORTS)) {
    it(`${pkg}`, async () => {
      const result = (await REPORT)[pkg]
      expect(result.error, `${pkg} 在原生 import() 下加载失败`).toBeUndefined()
      for (const [name, type] of Object.entries(result.names)) {
        expect(type, `${pkg} 的命名空间上没有 ${name}(具名导出认不出就改从 default 上读)`).not.toBe('undefined')
      }
      if (Object.keys(result.onDefault).length > 0) expect(result.defaultType, `${pkg} 没有 default`).not.toBe('undefined')
      for (const [name, present] of Object.entries(result.onDefault)) {
        expect(present, `${pkg} 的 default 上没有 ${name}`).toBe(true)
      }
    })
  }
})

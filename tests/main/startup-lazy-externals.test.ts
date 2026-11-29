// =============================================================
// batch 242 — 主进程启动时不加载只在个别功能里才用到的外部包
//               (src/main 下对这些包的引用方式)
//
// 缺陷形态:主进程启动要先求值整份入口包。剖析(2026-11-29,开发树起真实应用 + 给 Module._load 计时)量到
// 这一步本机暖启动 460–540 毫秒、冷启动约 1 秒,而之后到窗口可见只要约 370 毫秒 —— 出窗口的时间一半多
// 花在这里。其中大头不是解析 3 MB 的包(只有约 25 毫秒),而是一启动就把几个只在个别功能里才用到的
// 外部包整份加载了:selfsigned(WebUI 自签证书,连带 @peculiar/x509 / asn1 一整串)、飞书 SDK
// (连带 axios / protobufjs)、xlsx(码表约 40 毫秒)、pinyin-pro。它们都在模块顶层被 import / require,
// 于是只要那个模块在启动闭包里,包就一定被加载。
//
// 契约:LAZY_EXTERNALS 里的包,src/main 下只许「用到才加载」——
//   - 不许在模块顶层静态 import(类型引用 `import type` 不算,编译后不存在);
//   - 不许在模块顶层用 const / let / var 接一个加载它的调用(createRequire(...)('包名') 这类);
//   - 函数体内的 await import('包名') / createRequire(...)('包名') / 经 xlsx-workbook 的 loadXlsx() 都行。
// 真实产物上「启动后没加载」由 npm run startup:profile -- --assert-not 在本机核对(要起真应用,CI 跑不了)。
// =============================================================

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LAZY_EXTERNALS, topLevelLoadKinds } from '../../scripts/lib/startup-lazy-externals.mjs'
import { stripComments } from '../../scripts/lib/test-temp-hygiene.mjs'

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.tsx?$/.test(name) ? [full] : []
  })
}

/** src/main 下对名单里的包的每一处「模块顶层加载」:[文件, 包, 种类] */
function findTopLevelLoads(): Array<[string, string, string[]]> {
  const found: Array<[string, string, string[]]> = []
  for (const file of sourceFiles(MAIN)) {
    const text = stripComments(readFileSync(file, 'utf8'))
    for (const name of LAZY_EXTERNALS) {
      const kinds = topLevelLoadKinds(text, name)
      if (kinds.length > 0) found.push([relative(MAIN, file), name, kinds])
    }
  }
  return found
}

describe('主进程启动闭包:只在个别功能里用到的外部包不许在模块顶层加载', () => {
  it('名单就是这五个(前四个是 batch242 的启动剖析照出来的,electron-updater 是 batch243;cross-spawn 启动时真用得到,不进名单——见脚本里的说明)', () => {
    expect([...LAZY_EXTERNALS]).toEqual([
      'selfsigned',
      '@larksuiteoapi/node-sdk',
      'xlsx',
      'pinyin-pro',
      'electron-updater',
    ])
  })

  it('src/main 里没有任何文件在模块顶层加载它们(静态 import、副作用 import、顶层变量接住加载调用都算)', () => {
    expect(findTopLevelLoads()).toEqual([])
  })
})

describe('判定规则 topLevelLoadKinds', () => {
  const kinds = (source: string) => topLevelLoadKinds(stripComments(source), 'xlsx')

  it('顶层静态 import(跨行的也算)与顶层副作用 import 算违规', () => {
    expect(kinds(`import * as XLSX from 'xlsx'`)).toEqual(['import'])
    expect(kinds(`import { read } from 'xlsx'\nimport fs from 'node:fs'`)).toEqual(['import'])
    expect(kinds(`import {\n  read,\n  utils,\n} from 'xlsx/dist/xlsx.js'`)).toEqual(['import'])
    expect(kinds(`export { read } from 'xlsx'`)).toEqual(['import'])
    expect(kinds(`import 'xlsx'`)).toEqual(['bare'])
  })

  it('顶层变量接住加载调用算违规(createRequire(...)("包名")、顶层的 await import 这类——后者只是把加载推迟了一个微任务,仍在模块求值里)', () => {
    expect(kinds(`const selfsigned = requireSelfsigned('xlsx')`)).toEqual(['load'])
    expect(kinds(`const { read } = require('xlsx')`)).toEqual(['load'])
    expect(kinds(`const XLSX = await import('xlsx')`)).toEqual(['load'])
  })

  it('类型引用、函数体内的加载(含 await import)不算', () => {
    expect(kinds(`import type * as XLSX from 'xlsx'`)).toEqual([])
    expect(kinds(`function load() {\n  const XLSX = require('xlsx')\n  return XLSX\n}`)).toEqual([])
    expect(kinds(`async function start() {\n  const sdk = await import('xlsx')\n  return sdk\n}`)).toEqual([])
    expect(kinds(`export function loadXlsx() {\n  loaded ??= requireXlsx('xlsx')\n}`)).toEqual([])
  })

  it('名字是别的前缀或子串的不算(xlsx 与 xlsx-style、openxlsx 各不相干)', () => {
    expect(topLevelLoadKinds(`import a from 'xlsx-style'`, 'xlsx')).toEqual([])
    expect(topLevelLoadKinds(`import a from 'openxlsx'`, 'xlsx')).toEqual([])
  })

  it('注释里提到的 import 不算', () => {
    expect(kinds(`// 以前是 import * as XLSX from 'xlsx'\nimport type * as XLSX from 'xlsx'\n`)).toEqual([])
  })
})

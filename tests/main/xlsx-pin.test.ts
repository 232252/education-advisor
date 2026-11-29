// =============================================================
// batch 230 — xlsx 只从 SheetJS 官方 CDN 装,且版本不低于两个安全公告的修复版
//
// 缺陷形态:npm 上的 xlsx 停在 0.18.5(官方文档称「a known registry bug」),带着两个 high 公告——
// 原型污染(<0.19.3)与 ReDoS(<0.20.2)。修复版只在 SheetJS 自己的 CDN 上。此前仓库为了「留在 npm 上」
// 把版本钉在 ^0.18.5,THIRD-PARTY-NOTICES.md 里写的理由(「后续版本改成了专有许可」)并不成立:
// CDN 的 0.20.3 带的 LICENSE 与 0.18.5 的逐字相同(Apache-2.0,SheetJS LLC)。教师导入的、agent 读到的
// Excel 都经它解析,一份精心构造的表格就能触发。
//
// 契约:
//   - 根声明的 xlsx 是 https 的 SheetJS CDN tarball,与锁文件里 resolved 的地址字面一致,且锁里有 integrity;
//   - 装着的版本不低于 0.20.2(两个公告的修复版里较高的那个);
//   - xlsx 在 dependabot 的 ignore 里(tarball 依赖 dependabot 升不了,写明省得每周开无效 PR);
//   - 源码不再调 XLSX.readFile / XLSX.writeFile:0.20 的 ESM 入口不带 Node 的 fs(readFile 在测试里
//     直接报错),一律自己读字节 / 写 Buffer(见 src/main/services/files/xlsx-workbook.ts)。
// =============================================================

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../../scripts/lib/test-temp-hygiene.mjs'
import { dependabotIgnoredNames } from '../../scripts/lib/vendor-pins.mjs'

const REPO = join(import.meta.dirname, '../..')
const read = (file: string) => readFileSync(join(REPO, file), 'utf8')
const CDN = 'https://cdn.sheetjs.com/'
const MIN_SAFE = [0, 20, 2]

type Lock = { packages: Record<string, { version?: string; resolved?: string; integrity?: string }> }

/** [major, minor, patch];预发布标签忽略(只用来比较「不低于修复版」) */
function versionParts(version: string): number[] {
  const [core] = version.split('-')
  return core.split('.').map((n) => Number.parseInt(n, 10) || 0)
}

function atLeast(version: string, floor: number[]): boolean {
  const a = versionParts(version)
  for (let i = 0; i < floor.length; i++) {
    if ((a[i] ?? 0) !== floor[i]) return (a[i] ?? 0) > floor[i]
  }
  return true
}

/** 目录下全部源码文件里,哪些在注释之外含有某个字面量 */
function filesContaining(dir: string, literal: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) filesContaining(full, literal, out)
    else if (/\.(?:ts|tsx|mts|cts)$/.test(name) && stripComments(readFileSync(full, 'utf8')).includes(literal)) {
      out.push(full)
    }
  }
  return out
}

describe('xlsx 的来源与版本', () => {
  const lock = JSON.parse(read('package-lock.json')) as Lock
  const entry = lock.packages['node_modules/xlsx']
  const spec = (JSON.parse(read('package.json')) as { dependencies?: Record<string, string> }).dependencies?.xlsx

  it('versionParts / atLeast 认得版本高低', () => {
    expect(atLeast('0.20.2', MIN_SAFE)).toBe(true)
    expect(atLeast('0.20.3', MIN_SAFE)).toBe(true)
    expect(atLeast('0.21.0', MIN_SAFE)).toBe(true)
    expect(atLeast('0.20.1', MIN_SAFE)).toBe(false)
    expect(atLeast('0.18.5', MIN_SAFE)).toBe(false)
    expect(atLeast('1.0.0', MIN_SAFE)).toBe(true)
    expect(atLeast('0.20.3-rc.1', MIN_SAFE)).toBe(true)
  })

  it('根声明的是 SheetJS CDN 的 tarball,与锁文件 resolved 字面一致,锁里有 integrity', () => {
    expect(spec?.startsWith(CDN), `xlsx 的声明不是 ${CDN} 开头:${spec}`).toBe(true)
    expect(entry?.resolved, '锁文件里 xlsx 的 resolved 与根声明不一致').toBe(spec)
    expect(entry?.integrity, '锁文件里 xlsx 没有 integrity(tarball 依赖必须钉哈希)').toMatch(/^sha512-/)
  })

  it('装着的版本不低于两个安全公告的修复版(原型污染 <0.19.3、ReDoS <0.20.2)', () => {
    const installed = join(REPO, 'node_modules/xlsx/package.json')
    if (!existsSync(installed)) return // 没装依赖(只跑静态检查的环境)时只看锁文件
    const installedVersion = (JSON.parse(readFileSync(installed, 'utf8')) as { version: string }).version
    expect(entry?.version, '装着的与锁文件里的不是同一个版本').toBe(installedVersion)
    expect(atLeast(installedVersion, MIN_SAFE), `xlsx ${installedVersion} 低于修复版`).toBe(true)
  })

  it('xlsx 在 dependabot 的 ignore 里', () => {
    expect([...dependabotIgnoredNames(read('.github/dependabot.yml'))]).toContain('xlsx')
  })

  it('源码不再调 XLSX.readFile / XLSX.writeFile(自己读字节、写 Buffer 再原子落盘)', () => {
    const src = join(REPO, 'src')
    const offenders = [
      ...filesContaining(src, 'XLSX.readFile('),
      ...filesContaining(src, 'XLSX.writeFile('),
    ].map((file) => file.slice(REPO.length + 1).replace(/\\/g, '/'))
    expect(
      offenders,
      '这些文件直接调了 XLSX.readFile / XLSX.writeFile:读走 files/xlsx-workbook.ts 的 readExcelWorkbook,写用 XLSX.write 拿 Buffer 再 atomicWrite',
    ).toEqual([])
  })
})

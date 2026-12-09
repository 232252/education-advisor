// =============================================================
// 守卫: 批改页里「选文件 → 交给主进程」一律走 pickFileRefs
//   (桌面给路径、网页版给上传得到的 fileId, 都带原文件名; 形态与主进程收的 GradingFileRef 同构)。
// 不许再用 pickFiles / pickFile: 它们的返回值在网页版上是不透明 fileId —— 桌面主窗口自 #69 起
// 也走 Web 桥, 把它当路径交给主进程会被拒(「Web 上传文件必须提供非空 fileId」),
// 「导入试卷 / 从样卷识别 / 母版标定」就这样断了四个 beta 都没人发现: 单测把选文件替身成路径,
// 启动探针不走导入。新写的选文件入口也别再踩一遍。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 仓库根: tests/renderer/pages/grading 往上四层
const ROOT = path.resolve(import.meta.dirname, '../../../..')
const SCOPE = [
  'src/renderer/pages/Grading',
  'src/renderer/components/print/TemplateCalibrateDialog.tsx',
]

/** 只看代码: 注释里可以提 pickFiles(说明为什么不用它) */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

/**
 * 返回违规的行号(0 起): 调用 pickFile(...) / pickFiles(...), 或把它们 import 进来。
 * 只认这两种代码形态 —— 文案键名里带 pickFiles(page.grading.autopilot.pickFiles)不算。
 */
const RAW_PICKER_CALL = /\bpickFiles?\s*\(/
const RAW_PICKER_IMPORT = /\bimport\s*(type\s*)?\{[^}]*\bpickFiles?\b[^}]*\}/

function findRawPickerLines(source: string): number[] {
  const lines: number[] = []
  stripComments(source)
    .split('\n')
    .forEach((line, i) => {
      if (RAW_PICKER_CALL.test(line) || RAW_PICKER_IMPORT.test(line)) lines.push(i)
    })
  return lines
}

function listSources(): string[] {
  const out: string[] = []
  for (const rel of SCOPE) {
    const abs = path.join(ROOT, rel)
    if (fs.statSync(abs).isFile()) {
      out.push(rel)
      continue
    }
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const child = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(child)
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          out.push(path.relative(ROOT, child).replace(/\\/g, '/'))
        }
      }
    }
    walk(abs)
  }
  return out.sort()
}

describe('批改页选文件只走 pickFileRefs', () => {
  it('扫描器认得出违规与合规两种写法(自检)', () => {
    expect(findRawPickerLines('const paths = await pickFiles({})')).toEqual([0])
    expect(findRawPickerLines('const p = await pickFile ( {})')).toEqual([0])
    expect(
      findRawPickerLines('import { pickFolder, pickFile as choose } from "../../../lib/dialog"'),
    ).toEqual([0])
    expect(findRawPickerLines("import type { pickFiles } from '../../../lib/dialog'")).toEqual([0])
    // 合规: pickFileRefs / pickFolder; 文案键名里带 pickFiles、注释里提到, 都不算
    expect(
      findRawPickerLines(
        [
          "// 不要拿 pickFiles 的返回值当路径交给主进程",
          "const files = await pickFileRefs({})",
          "{t('page.grading.autopilot.pickFiles', '选择文件')}",
          "const folder = await pickFolder()",
        ].join('\n'),
      ),
    ).toEqual([])
  })

  it('扫描范围不是空的(空范围永远通过, 等于没守)', () => {
    const files = listSources()
    expect(files).toContain('src/renderer/pages/Grading/components/PapersTable.tsx')
    expect(files).toContain('src/renderer/components/print/TemplateCalibrateDialog.tsx')
    expect(files.length).toBeGreaterThan(5)
  })

  it('批改页与母版标定里没有 pickFile / pickFiles 的调用或导入', () => {
    const offenders = listSources().flatMap((rel) =>
      findRawPickerLines(fs.readFileSync(path.join(ROOT, rel), 'utf8')).map((line) => `${rel}:${line + 1}`),
    )
    expect(offenders).toEqual([])
  })
})

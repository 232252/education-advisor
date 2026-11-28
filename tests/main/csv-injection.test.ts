// batch 55 — write_csv 无 CSV 注入中和
// 学生姓名/评语可经导入 Excel 被攻击者影响,=HYPERLINK 等单元格
// 教师双击即在 Excel 执行公式(钓鱼)。summary-export 已中和,此兄弟工具漏。
// 契约: 文本以 = + - @ 开头前置单引号中和(与 csvCell 同口径)。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { writeCsvTool } from '../../src/main/services/files/csv-tools'

const tmpDir = path.join(
  fileTmpDir(),
  `csv-inject-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

afterAll(async () => {
  try {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('writeCsvTool — CSV 注入中和', () => {
  it('= + - @ 开头的文本单元格前置单引号', async () => {
    const file = path.join(tmpDir, 'inject.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name', 'comment'],
      rows: [
        ['=1+1', '+cmd'],
        ['-2', '@SUM(A1)'],
      ],
    })
    const content = await fsp.readFile(file, 'utf-8')
    expect(content).toContain("'=1+1")
    expect(content).toContain("'+cmd")
    expect(content).toContain("'-2")
    expect(content).toContain("'@SUM(A1)")
    // 不得有裸公式单元格
    expect(content).not.toMatch(/(^|,)=1\+1(,|$)/m)
  })

  it('普通文本与数字不受影响', async () => {
    const file = path.join(tmpDir, 'plain.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name', 'score'],
      rows: [['张三', '95']],
    })
    const content = await fsp.readFile(file, 'utf-8')
    expect(content).toContain('张三')
    expect(content).toContain('95')
    expect(content).not.toContain("'张三")
    expect(content).not.toContain("'95")
  })
})
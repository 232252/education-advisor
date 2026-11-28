// =============================================================
// batch 109 — read_excel maxRows 负数/小数静默丢行
// params.maxRows || 5000 不拒负数: maxRows:-1 时 slice(0,-1)
// 静默丢末行且回执称「已截断为 -1 行」(教师漏掉最后一名学生);
// 0.5 → floor 0 → 空表;超大值无上限。
// 契约: 非法值(负数/0/NaN/Infinity/非数值)明确抛错;
//       小数 floor 钳 ≥1;上限钳 MAX_EXCEL_ROWS;正整数行为不变。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readExcelTool, writeExcelTool } from '../../src/main/services/file-tools'

const tmpRoot = path.join(
  fileTmpDir(),
  `excel-maxrows-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
let filePath: string

beforeAll(async () => {
  await fsp.mkdir(tmpRoot, { recursive: true })
  filePath = path.join(tmpRoot, 'rows.xlsx')
  await writeExcelTool.execute('w', {
    path: filePath,
    sheets: [
      { name: 'S', headers: ['n'], rows: Array.from({ length: 20 }, (_, i) => [String(i + 1)]) },
    ],
  })
})

afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

const readText = async (maxRows?: number) => {
  const r = await readExcelTool.execute('r', { path: filePath, ...(maxRows === undefined ? {} : { maxRows }) })
  return (r.content[0] as { text: string }).text
}

describe('read_excel — maxRows 守卫', () => {
  it('负数 → 抛错不静默丢末行', async () => {
    await expect(readText(-1)).rejects.toThrow(/maxRows/)
  })

  it('0 → 抛错', async () => {
    await expect(readText(0)).rejects.toThrow(/maxRows/)
  })

  it('NaN/Infinity → 抛错', async () => {
    await expect(readText(Number.NaN)).rejects.toThrow(/maxRows/)
    await expect(readText(Number.POSITIVE_INFINITY)).rejects.toThrow(/maxRows/)
  })

  it('小数 2.9 → floor 2 生效(不 slice 出 2.9 行歧义)', async () => {
    const text = await readText(2.9)
    expect(text).toContain('已截断为 2 行')
  })

  it('超大值 → 钳到上限 5000(21 行全量,不误标截断)', async () => {
    const text = await readText(1_000_000)
    expect(text).toContain('总行数: 21')
    expect(text).not.toContain('已截断')
  })

  it('正整数 10 → 行为不变(回归锚)', async () => {
    const text = await readText(10)
    expect(text).toContain('已截断为 10 行')
  })

  it('未传 → 默认全量(回归锚)', async () => {
    const text = await readText()
    expect(text).toContain('总行数: 21')
    expect(text).not.toContain('已截断')
  })
})

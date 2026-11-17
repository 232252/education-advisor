// =============================================================
// batch 87 — 多表导入必须受总行数上限约束
// 缺陷: parseStudentImportMatrix 单表限 MAX_IMPORT_ROWS,
// parseStudentImportSheets 跨表累加无总量闸 → 3 表×3000 行
// 9000 行全量通过,绕过上限(内存/主进程阻塞风险)。
// 契约: 跨表累计超 MAX_IMPORT_ROWS 拒绝,零行返回。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  MAX_IMPORT_ROWS,
  parseStudentImportSheets,
} from '../../src/main/ipc/students/excel-import'

function makeSheet(name: string, count: number) {
  const matrix: unknown[][] = [['姓名', '班级']]
  for (let i = 0; i < count; i++) {
    matrix.push([`${name}生${i}`, '一班'])
  }
  return { name, matrix }
}

const classIndex = new Map([['一班', 'G1-1']])

describe('parseStudentImportSheets — 总量上限', () => {
  it('单表恰好上限行数通过(回归锚)', () => {
    const r = parseStudentImportSheets(
      [makeSheet('甲', MAX_IMPORT_ROWS)],
      new Set(),
      classIndex,
    )
    expect(r.success).toBe(true)
    expect(r.rows.length).toBe(MAX_IMPORT_ROWS)
  })

  it('多表累计超上限必须拒绝且零行', () => {
    const per = Math.floor(MAX_IMPORT_ROWS / 2) + 100
    const r = parseStudentImportSheets(
      [makeSheet('甲', per), makeSheet('乙', per), makeSheet('丙', per)],
      new Set(),
      classIndex,
    )
    expect(r.success).toBe(false)
    expect(r.rows).toHaveLength(0)
    expect(r.error).toContain(String(MAX_IMPORT_ROWS))
  })

  it('多表累计恰好上限通过', () => {
    const half = Math.floor(MAX_IMPORT_ROWS / 2)
    const r = parseStudentImportSheets(
      [makeSheet('甲', half), makeSheet('乙', MAX_IMPORT_ROWS - half)],
      new Set(),
      classIndex,
    )
    expect(r.success).toBe(true)
    expect(r.rows.length).toBe(MAX_IMPORT_ROWS)
  })
})

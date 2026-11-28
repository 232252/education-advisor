// =============================================================
// batch 112 — 学生导入解析前体积闸缺失
// readExcelSheets 先 XLSX.readFile+sheet_to_json 全量物化,
// MAX_IMPORT_ROWS 闸在解析后才拒 — 超大/恶意 xlsx 在拒绝前已
// 阻塞主进程/OOM。契约: 解析前 stat 体积上限拒绝;正常文件不受影响。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  MAX_IMPORT_FILE_BYTES,
  readExcelSheets,
} from '../../src/main/ipc/students/excel-import'

const tmpRoot = path.join(
  fileTmpDir(),
  `import-size-gate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

beforeAll(async () => {
  await fsp.mkdir(tmpRoot, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

describe('readExcelSheets — 解析前体积闸', () => {
  it('超过上限的文件: 解析前拒绝(不物化)', async () => {
    const file = path.join(tmpRoot, 'huge.xlsx')
    // 稀疏填充到上限+1 字节(内容无需合法 xlsx — 闸在解析前)
    await fsp.writeFile(file, Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x41))
    expect(() => readExcelSheets(file)).toThrow(/文件过大/)
  })

  it('恰好等于上限: 不因体积拒绝(进入解析阶段)', async () => {
    const file = path.join(tmpRoot, 'edge.xlsx')
    await fsp.writeFile(file, Buffer.alloc(MAX_IMPORT_FILE_BYTES, 0x41))
    // 内容非法 xlsx → 解析错误,但不得是体积错误
    let msg = ''
    try {
      readExcelSheets(file)
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e)
    }
    expect(msg).not.toContain('文件过大')
  })

  it('正常小文件照常解析(回归锚)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const XLSX = require('xlsx') as typeof import('xlsx')
    const file = path.join(tmpRoot, 'ok.xlsx')
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['name'], ['张三']]), 'students')
    XLSX.writeFile(wb, file)
    const sheets = readExcelSheets(file)
    expect(sheets.length).toBe(1)
    expect(sheets[0].matrix[1][0]).toBe('张三')
  })
})

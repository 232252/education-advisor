// =============================================================
// batch 111 — UI 导入只读首个工作表,多表花名册静默漏人
// students:parse-excel 走 readExcelMatrix(仅 sheets[0]),而 Agent
// 链路已用 parseStudentImportSheets 合并寄宿/走读分表。教师经 UI
// 导入多 sheet 花名册,第 2 表起学生全部丢失且无提示。
// 契约: 多表合并解析;跨表重名去重;单表行为不变。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '../../src/shared/ipc-channels'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  eaaExecute: vi.fn(),
  classList: [] as Array<{
    id: string
    class_id: string
    name: string
    archived: boolean
    created_at: number
  }>,
  invalidate: vi.fn(),
  applyProfile: vi.fn(async () => ({ written: true })),
  registerPrivacy: vi.fn(async () => ({ registered: 0, skippedLocked: true })),
}))

vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.eaaExecute },
}))
vi.mock('../../src/main/services/class-service', () => ({
  classService: { list: () => mocks.classList },
}))
vi.mock('../../src/main/ipc/eaa/cache', () => ({
  invalidateStudentsCacheNow: mocks.invalidate,
}))
vi.mock('../../src/main/services/profile-import', () => ({
  applyStudentRosterProfile: mocks.applyProfile,
  registerRosterPrivacy: mocks.registerPrivacy,
  isAlreadyExistsError: () => false,
}))

const { registerStudentExcelHandlers } = await import(
  '../../src/main/ipc/students/excel-import-handlers'
)

const tmpRoot = path.join(
  fileTmpDir(),
  `excel-multisheet-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

function writeMultiSheet(fileName: string, sheets: Array<{ name: string; rows: unknown[][] }>): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const XLSX = require('xlsx') as typeof import('xlsx')
  const filePath = path.join(tmpRoot, fileName)
  const wb = XLSX.utils.book_new()
  for (const s of sheets) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows), s.name)
  }
  XLSX.writeFile(wb, filePath)
  return filePath
}

const handlers = new Map<string, (...args: unknown[]) => unknown>()

beforeAll(async () => {
  await fsp.mkdir(tmpRoot, { recursive: true })
  registerStudentExcelHandlers()
  for (const [channel, fn] of mocks.handle.mock.calls as Array<[string, unknown]>) {
    handlers.set(channel, fn as (...args: unknown[]) => unknown)
  }
})

afterAll(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classList.length = 0
  mocks.classList.push({
    id: '1',
    class_id: 'G7-1',
    name: '七年级1班',
    archived: false,
    created_at: 0,
  })
  mocks.eaaExecute.mockResolvedValue({
    success: true,
    data: { students: [] },
    stderr: '',
    exitCode: 0,
  })
})

const parse = (filePath: string) =>
  (handlers.get(IPC.IPC_STUDENTS_PARSE_EXCEL) as (e: unknown, p: string) => Promise<unknown>)(
    { sender: { send: vi.fn(), isDestroyed: () => false } },
    filePath,
  )

describe('students:parse-excel — 多工作表合并', () => {
  it('寄宿/走读分表: 两表学生都进预览(缺陷形态: 只读首表漏人)', async () => {
    const file = writeMultiSheet('multi.xlsx', [
      { name: '寄宿', rows: [['name', 'class_name'], ['张三', '七年级1班']] },
      { name: '走读', rows: [['name', 'class_name'], ['李四', '七年级1班']] },
    ])
    const preview = (await parse(file)) as {
      success: boolean
      rows: Array<{ name: string }>
      totalRows: number
    }
    expect(preview.success).toBe(true)
    expect(preview.rows.map((r) => r.name)).toEqual(['张三', '李四'])
    expect(preview.totalRows).toBe(2)
  })

  it('跨表重名: 第二表同名记 duplicate_in_file 不重复导入', async () => {
    const file = writeMultiSheet('dup.xlsx', [
      { name: 'A', rows: [['name'], ['张三']] },
      { name: 'B', rows: [['name'], ['张三'], ['王五']] },
    ])
    const preview = (await parse(file)) as {
      success: boolean
      rows: Array<{ name: string }>
      errors: Array<{ name: string; reason: string }>
    }
    expect(preview.success).toBe(true)
    expect(preview.rows.map((r) => r.name)).toEqual(['张三', '王五'])
    expect(preview.errors.some((e) => e.reason === 'duplicate_in_file')).toBe(true)
  })

  it('单表行为不变(回归锚)', async () => {
    const file = writeMultiSheet('single.xlsx', [
      { name: 'students', rows: [['name', 'class_name'], ['张三', '七年级1班']] },
    ])
    const preview = (await parse(file)) as {
      success: boolean
      rows: Array<{ name: string; classId: string | null }>
    }
    expect(preview.success).toBe(true)
    expect(preview.rows[0]).toMatchObject({ name: '张三', classId: 'G7-1' })
  })

  it('空表跳过,含表头表照常解析', async () => {
    const file = writeMultiSheet('with-empty.xlsx', [
      { name: '空白', rows: [['', ''], ['', '']] },
      { name: 'students', rows: [['name'], ['张三']] },
    ])
    const preview = (await parse(file)) as { success: boolean; rows: Array<{ name: string }> }
    expect(preview.success).toBe(true)
    expect(preview.rows.map((r) => r.name)).toEqual(['张三'])
  })
})

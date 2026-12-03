// =============================================================
// batch 65 — 三个主进程缺陷
// ①privacy-guard wrapTool 仅还原顶层字符串: names:['S_001'] /
//   students:[{name:'S_001'}] 整体透传 → 班里真实建出化名学生。
//   契约: 数组/嵌套对象内的化名同样还原。
// ②write_csv schema 宣称可选 gbk 但恒写 utf-8 且回执显示 gbk 假成功。
//   契约: 不支持的编码明确报错(不静默写错编码)。
// ③csvToMarkdownTable 引号内孤立 \r 原样保留(只替换 \r?\n),
//   送 LLM 的表格行内嵌裸 CR 行结构破坏。契约: 孤立 \r 也归一为空格。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const bridgeMock = vi.hoisted(() => ({
  execute: vi.fn(),
  getPrivacyPasswordEpoch: vi.fn(() => 0),
}))
const settingsMock = vi.hoisted(() => ({
  getSettings: vi.fn(() => ({ privacy: { enabled: false, autoAnonymize: false } })),
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: bridgeMock }))
vi.mock('../../src/main/services/settings-service', () => ({ settingsService: settingsMock }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), initLogger: vi.fn(), getLogFile: vi.fn(() => '') }))

import {
  invalidatePrivacyGuardCache,
  PrivacyGuard,
} from '../../src/main/services/agent/privacy-guard'
import { writeCsvTool } from '../../src/main/services/files/csv-tools'
import { csvToMarkdownTable } from '../../src/main/services/grading/sample-ingest'

const LIST_OUTPUT = {
  mappings: [{ entityType: 'S', pseudonym: 'S_001', realName: '王小明' }],
}

async function makeGuard(): Promise<PrivacyGuard> {
  invalidatePrivacyGuardCache()
  bridgeMock.execute.mockResolvedValue({ success: true, data: LIST_OUTPUT, stderr: '', exitCode: 0 })
  return PrivacyGuard.create()
}

describe('wrapTool — 数组/嵌套入参化名还原', () => {
  it('names 字符串数组内的化名还原为真名', async () => {
    const g = await makeGuard()
    const calls: Array<Record<string, unknown>> = []
    const tool = g.wrapTool({
      name: 'eaa_import_students',
      execute: async (_id: string, params: Record<string, unknown>) => {
        calls.push(params)
        return 'ok'
      },
    })
    await tool.execute('tc1', { names: ['S_001', '普通名'] })
    expect(calls[0].names).toEqual(['王小明', '普通名'])
  })

  it('students 对象数组内嵌套字段化名还原', async () => {
    const g = await makeGuard()
    const calls: Array<Record<string, unknown>> = []
    const tool = g.wrapTool({
      name: 'eaa_import_students',
      execute: async (_id: string, params: Record<string, unknown>) => {
        calls.push(params)
        return 'ok'
      },
    })
    await tool.execute('tc1', {
      students: [{ name: 'S_001', note: '联系 P_001 家长' }],
    })
    const students = calls[0].students as Array<{ name: string; note: string }>
    expect(students[0].name).toBe('王小明')
    expect(students[0].note).toBe('联系 P_001 家长') // 无映射的化名原样(不猜测)
  })

  it('非字符串值(数字/布尔)不受影响', async () => {
    const g = await makeGuard()
    const calls: Array<Record<string, unknown>> = []
    const tool = g.wrapTool({
      name: 'eaa_add_event',
      execute: async (_id: string, params: Record<string, unknown>) => {
        calls.push(params)
        return 'ok'
      },
    })
    await tool.execute('tc1', { student_name: 'S_001', delta: -2, flags: [true, 3] })
    expect(calls[0].delta).toBe(-2)
    expect(calls[0].flags).toEqual([true, 3])
  })
})

describe('write_csv — 不支持的编码明确报错', () => {
  const tmpDir = path.join(fileTmpDir(), `csv-enc-${Date.now()}`)
  beforeAll(async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
  })
  afterAll(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  })

  it('encoding=gbk 报错而非静默写 utf-8 假成功', async () => {
    const file = path.join(tmpDir, 'gbk.csv')
    await expect(
      writeCsvTool.execute('t', {
        path: file,
        headers: ['姓名'],
        rows: [['张三']],
        encoding: 'gbk',
      }),
    ).rejects.toThrow(/gbk|编码/)
  })

  it('utf-8-sig 照常写入(不回归)', async () => {
    const file = path.join(tmpDir, 'utf8.csv')
    await writeCsvTool.execute('t', { path: file, headers: ['姓名'], rows: [['张三']] })
    const buf = await fsp.readFile(file)
    expect(buf[0]).toBe(0xef) // BOM
  })
})

describe('csvToMarkdownTable — 孤立回车归一', () => {
  it('引号内孤立 \\r 不残留(行结构不破坏)', () => {
    const md = csvToMarkdownTable('"a\rb",c\n1,2')
    expect(md).not.toContain('\r')
    expect(md.split('\n').length).toBe(3) // 表头+分隔+数据行
  })
})
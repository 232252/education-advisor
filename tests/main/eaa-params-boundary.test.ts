// =============================================================
// batch 276 — EAA 参数组装(ipc/eaa/params.ts)与导出 / 导入 / 仪表盘 IPC(ipc/eaa/handlers-export.ts)的边界测试
//
// 此前只有 buildRangeArgs 的 limit 边界 5 例;导出 / 导入 / 仪表盘三个入口整份没盖,
// 且经本机 WebUI 网关同样可达(路径类参数最终拼进 CLI 的参数表)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '@shared/ipc-channels'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

const mocks = vi.hoisted(() => ({
  execute: vi.fn(async () => ({ success: true, data: null })),
  getSupportedExportFormats: vi.fn(async () => ['csv', 'json', 'html']),
  invalidateStudentsCache: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: class {},
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: {
    execute: mocks.execute,
    getSupportedExportFormats: mocks.getSupportedExportFormats,
  },
}))

import { registerExportHandlers } from '../../src/main/ipc/eaa/handlers-export'
import {
  buildDashboardArgs,
  buildExportFileArgs,
  buildImportArgs,
  buildRangeArgs,
  buildSetStudentMetaArgs,
} from '../../src/main/ipc/eaa/params'

async function call(channel: string, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn({} as never, ...args)
}

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  registerExportHandlers({ invalidateStudentsCache: mocks.invalidateStudentsCache })
})

describe('参数组装 — set-student-meta', () => {
  it('名字 / 分组 / 角色去掉首尾空白与不可见字符;clearClassId 压过 classId', () => {
    expect(
      buildSetStudentMetaArgs({
        name: '\u200B张三 ',
        group: ' 一组',
        role: '班长',
        classId: 'G7-3',
        clearClassId: true,
      } as never),
    ).toEqual(['张三', '--group', '一组', '--role', '班长', '--clear-class-id'])
    expect(
      buildSetStudentMetaArgs({
        name: '李四',
        group: '',
        role: '',
        classId: 'G7-3',
        clearClassId: false,
      } as never),
    ).toEqual(['李四', '--class-id', 'G7-3'])
  })

  it('名字带路径分隔符、classId 带 .. 或不是字母数字 → 抛错,不拼出可疑参数', () => {
    expect(() => buildSetStudentMetaArgs({ name: 'a/b' } as never)).toThrow(/path separators/)
    expect(() =>
      buildSetStudentMetaArgs({ name: '张三', classId: 'G7..3', clearClassId: false } as never),
    ).toThrow(/dot sequences/)
    expect(() =>
      buildSetStudentMetaArgs({ name: '张三', classId: 'G7;3', clearClassId: false } as never),
    ).toThrow(/alphanumeric/)
  })
})

describe('参数组装 — range(起止日期 + 条数)', () => {
  it('日期不是 YYYY-MM-DD(月 / 日不足两位、非数字、空)→ 错误', () => {
    for (const [start, end] of [
      ['2026-1-01', '2026-01-31'],
      ['20260101', '20260131'],
      ['abc', '2026-01-31'],
      ['', '2026-01-31'],
      ['2026-01-01', '2026/01/31'],
    ]) {
      expect(buildRangeArgs(start, end), `${start}~${end}`).toEqual({
        ok: false,
        error: 'start/end must be YYYY-MM-DD format',
      })
    }
  })

  it('start 晚于 end → 错误并点名两段日期;同一天 → 合法', () => {
    expect(buildRangeArgs('2026-02-01', '2026-01-31')).toEqual({
      ok: false,
      error: 'start (2026-02-01) must not be later than end (2026-01-31)',
    })
    expect(buildRangeArgs('2026-01-31', '2026-01-31')).toEqual({
      ok: true,
      args: ['2026-01-31', '2026-01-31'],
    })
  })

  it('limit 不传 / 0 / 负数 / NaN → 不带 --limit(CLI 用默认值);Infinity → 封顶 1000', () => {
    for (const limit of [undefined, 0, -5, Number.NaN]) {
      expect(buildRangeArgs('2026-01-01', '2026-01-31', limit), String(limit)).toEqual({
        ok: true,
        args: ['2026-01-01', '2026-01-31'],
      })
    }
    expect(buildRangeArgs('2026-01-01', '2026-01-31', Number.POSITIVE_INFINITY)).toEqual({
      ok: true,
      args: ['2026-01-01', '2026-01-31', '--limit', '1000'],
    })
  })
})

describe('参数组装 — 导出文件 / 导入文件 / 仪表盘目录', () => {
  it('导出文件:不传或空串 → 无参数;非字符串 / NUL / 穿越 / 扩展名不在白名单 → 错误并列出白名单;无扩展名与大写扩展名放行', () => {
    expect(buildExportFileArgs()).toEqual({ ok: true, args: [] })
    expect(buildExportFileArgs(7 as never)).toEqual({
      ok: false,
      error: 'outputFile must be a non-empty string',
    })
    // 空串 = 没给(界面清空了输入框):不报错,交给 CLI 用默认文件名
    expect(buildExportFileArgs('')).toEqual({ ok: true, args: [] })
    expect(buildExportFileArgs('C:/out/a\0.csv')).toEqual({
      ok: false,
      error: 'outputFile contains null bytes',
    })
    expect(buildExportFileArgs('C:/out/../a.csv')).toEqual({
      ok: false,
      error: 'outputFile contains path traversal (..)',
    })
    const badExt = buildExportFileArgs('C:/out/a.exe')
    expect(badExt.ok).toBe(false)
    expect(badExt.ok ? '' : badExt.error).toContain('.csv, .jsonl, .html, .json, .txt')
    expect(buildExportFileArgs('C:/out/report')).toEqual({
      ok: true,
      args: ['--output-file', 'C:/out/report'],
    })
    expect(buildExportFileArgs('C:/out/REPORT.HTML')).toEqual({
      ok: true,
      args: ['--output-file', 'C:/out/REPORT.HTML'],
    })
  })

  it('导入文件:非字符串 / 空 / 非JSON → 错误;json / JSONL 放行', () => {
    expect(buildImportArgs(undefined as never)).toEqual({
      ok: false,
      error: 'filePath must be a non-empty string',
    })
    expect(buildImportArgs('')).toEqual({ ok: false, error: 'filePath must be a non-empty string' })
    expect(buildImportArgs('C:/in/students.txt').ok).toBe(false)
    expect(buildImportArgs('C:/in/students.json')).toEqual({ ok: true, args: ['C:/in/students.json'] })
    expect(buildImportArgs('C:/in/students.JSONL')).toEqual({
      ok: true,
      args: ['C:/in/students.JSONL'],
    })
  })

  it('仪表盘目录:不传 → 无参数;带 .. / NUL → 错误;正常 → --output-dir', () => {
    expect(buildDashboardArgs()).toEqual({ ok: true, args: [] })
    expect(buildDashboardArgs('C:/out/../x')).toEqual({
      ok: false,
      error: 'outputDir contains path traversal (..)',
    })
    expect(buildDashboardArgs('C:/out/\0x')).toEqual({
      ok: false,
      error: 'outputDir contains null bytes',
    })
    expect(buildDashboardArgs('C:/out/dash')).toEqual({ ok: true, args: ['--output-dir', 'C:/out/dash'] })
  })
})

describe('导出 / 导入 / 仪表盘 IPC', () => {
  it('export: 格式不在 CLI 支持的清单里 → 失败信封(error 与 stderr 同文),不执行', async () => {
    const r = (await call(IPC.IPC_EAA_EXPORT, 'pdf', 'C:/out/a.csv')) as Record<string, unknown>
    expect(r.success).toBe(false)
    expect(r.error).toBe('format must be one of: csv, json, html')
    expect(r.stderr).toBe(r.error)
    expect(r.exitCode).toBe(-1)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('export: 路径不安全 → 失败信封;合法 → 先格式后文件', async () => {
    const bad = (await call(IPC.IPC_EAA_EXPORT, 'csv', 'C:/out/a.exe')) as Record<string, unknown>
    expect(bad.success).toBe(false)
    expect(mocks.execute).not.toHaveBeenCalled()

    await call(IPC.IPC_EAA_EXPORT, 'csv', 'C:/out/a.csv')
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'export',
      args: ['--format', 'csv', '--output-file', 'C:/out/a.csv'],
    })
  })

  it('import: 路径不合法 → 失败信封;合法 → 专属 120 秒超时,完成后清学生缓存', async () => {
    const bad = (await call(IPC.IPC_EAA_IMPORT, 'C:/in/a.txt')) as Record<string, unknown>
    expect(bad.success).toBe(false)
    expect(mocks.invalidateStudentsCache).not.toHaveBeenCalled()

    await call(IPC.IPC_EAA_IMPORT, 'C:/in/a.json')
    expect(mocks.execute).toHaveBeenCalledWith({
      command: 'import',
      args: ['C:/in/a.json'],
      timeout: 120_000,
    })
    expect(mocks.invalidateStudentsCache).toHaveBeenCalledTimes(1)
  })

  it('dashboard: 目录不合法 → 失败信封;合法 → 60 秒超时;不传目录 → 不带参数', async () => {
    const bad = (await call(IPC.IPC_EAA_DASHBOARD, 'C:/out/../x')) as Record<string, unknown>
    expect(bad.success).toBe(false)
    expect(mocks.execute).not.toHaveBeenCalled()

    await call(IPC.IPC_EAA_DASHBOARD, 'C:/out/dash')
    expect(mocks.execute).toHaveBeenLastCalledWith({
      command: 'dashboard',
      args: ['--output-dir', 'C:/out/dash'],
      timeout: 60_000,
    })
    await call(IPC.IPC_EAA_DASHBOARD)
    expect(mocks.execute).toHaveBeenLastCalledWith({ command: 'dashboard', args: [], timeout: 60_000 })
  })

  it('export-formats: 直接给 CLI 的清单;探测失败 → 回空数组(界面契约),不是失败信封', async () => {
    expect(await call(IPC.IPC_EAA_EXPORT_FORMATS)).toEqual(['csv', 'json', 'html'])
    mocks.getSupportedExportFormats.mockRejectedValueOnce(new Error('eaa not installed'))
    expect(await call(IPC.IPC_EAA_EXPORT_FORMATS)).toEqual([])
  })
})

import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paperSpecById, paperSpecToPdfPageSize } from '@shared/grading-geometry'

const state = vi.hoisted(() => ({
  task: {
    id: 't1',
    name: '期中考试',
    semester: '2026-1',
    rubric: [{ id: 'q1', title: '计算', fullMark: 10, order: 1, presetMarks: [] }],
    papers: [{
      id: 'p1',
      studentName: '张三',
      uploadedAt: '2026-01-01T00:00:00.000Z',
      status: 'graded',
      files: [{ name: 'p1.jpg', storedName: 'p1.jpg', mime: 'image/jpeg', bytes: 3 }],
      ai: { questions: [{ questionId: 'q1', score: 8, comment: '计算正确', evidence: '', deductionNotes: [] }], totalScore: 8, summary: '' },
    }],
  },
  html: '',
  destroyed: false,
  print: vi.fn((_opts: unknown, cb: (ok: boolean, reason?: string) => void) => cb(true)),
  printToPDF: vi.fn(async () => Buffer.from('%PDF-test')),
  getTask: vi.fn(async () => state.task),
  readPaperFile: vi.fn(async () => ({ mime: 'image/jpeg', base64: 'aGVsbG8=' })),
  buildSummaryCsv: vi.fn(() => '\uFEFFa,b\n1,2'),
}))

vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = {
      on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
        if (event === 'did-finish-load') queueMicrotask(() => cb({}))
      }),
      off: vi.fn(),
      executeJavaScript: vi.fn(async () => undefined),
      print: state.print,
      printToPDF: state.printToPDF,
    }
    // 同步读：替身的 did-finish-load 在微任务里就到，服务端打印完立刻删临时目录——
    // 异步读要跟清理赛跑，慢机器（macOS runner）上读到空串（12-03、12-05、12-07 各红一次）
    loadFile = vi.fn(async (filePath: string) => {
      state.html = readFileSync(filePath, 'utf8')
    })
    isDestroyed = () => state.destroyed
    destroy = () => { state.destroyed = true }
  },
  nativeImage: {
    createFromBuffer: () => ({ getSize: () => ({ width: 800, height: 1132 }) }),
  },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { getTask: state.getTask, readPaperFile: state.readPaperFile },
}))
vi.mock('../../src/main/services/grading/summary-export', () => ({
  buildSummaryCsv: state.buildSummaryCsv,
}))

import { PrintService } from '../../src/main/services/print-service'
import { tempDirAsync } from './helpers/temp-dir'

let root: string
let service: PrintService

beforeEach(async () => {
  vi.clearAllMocks()
  state.destroyed = false
  state.html = ''
  root = await tempDirAsync('ea-print-test-')
  service = new PrintService({ tempRoot: root })
})
afterEach(async () => {
  await service.dispose()
  await fsp.rm(root, { recursive: true, force: true })
})

describe('PrintService Host tasks', () => {
  it('silent overlay print uses hidden task window, exact B5 and cleans temp/window', async () => {
    const result = await service.printOverlay('t1', { paperSpecId: 'b5', duplexMode: 'longEdge', order: 'name-asc' })
    expect(result).toEqual({ ok: true })
    expect(state.print).toHaveBeenCalledWith(expect.objectContaining({
      silent: true,
      pageSize: { width: 176000, height: 250000 },
      margins: { marginType: 'none' },
      printBackground: true,
      duplexMode: 'longEdge',
    }), expect.any(Function))
    expect(state.html).toContain('width:176mm;height:250mm')
    expect(state.destroyed).toBe(true)
    expect(await fsp.readdir(root)).toEqual([])
  })

  it('PDF export returns opaque one-time download and release removes artifact', async () => {
    const ticket = await service.exportPdf('t1', { mode: 'paper', paperSpecId: '16k', fileName: '../report.pdf' })
    expect(ticket).toMatchObject({ fileName: '.._report.pdf', mimeType: 'application/pdf', bytes: 9 })
    expect(ticket).not.toHaveProperty('filePath')
    expect(state.printToPDF).toHaveBeenCalledWith(expect.objectContaining({ pageSize: paperSpecToPdfPageSize(paperSpecById('16k')) }))
    expect(state.destroyed).toBe(true)
    expect(await fsp.readdir(root)).toHaveLength(1)
    expect(() => service.consumeDownload(ticket.downloadId, 'other-client')).toThrow('拒绝')
    const download = service.consumeDownload(ticket.downloadId)
    expect(await fsp.readFile(download.filePath, 'utf8')).toBe('%PDF-test')
    expect(() => service.consumeDownload(ticket.downloadId)).toThrow('已过期')
    await service.releaseDownload(ticket.downloadId)
    expect(await fsp.readdir(root)).toEqual([])
  })

  it('CSV export is task-scoped and expired tickets are cleaned', async () => {
    service = new PrintService({ tempRoot: root, downloadTtlMs: 5 })
    const ticket = await service.exportSummaryCsv('t1', 'summary.csv')
    expect(ticket.fileName).toBe('summary.csv')
    expect(state.buildSummaryCsv).toHaveBeenCalledWith(state.task, { rosterNames: [] })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(() => service.consumeDownload(ticket.downloadId)).toThrow()
    await vi.waitFor(async () => {
      expect(await fsp.readdir(root)).toEqual([])
    })
  })

  it('CSV export: 日常作业默认文件名叫「作业汇总」,名单原样交给汇总', async () => {
    const examTask = state.task
    state.getTask.mockResolvedValueOnce({ ...examTask, kind: 'homework' } as typeof examTask)
    const ticket = await service.exportSummaryCsv('t1', undefined, 'local', ['张三', '李四'])
    expect(ticket.fileName).toBe('期中考试-作业汇总.csv')
    expect(state.buildSummaryCsv).toHaveBeenCalledWith({ ...examTask, kind: 'homework' }, {
      rosterNames: ['张三', '李四'],
    })
    // 考试卷的默认名不变
    const examTicket = await service.exportSummaryCsv('t1')
    expect(examTicket.fileName).toBe('期中考试-成绩汇总.csv')
  })
})

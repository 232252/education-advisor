// =============================================================
// grading-handlers — IPC 边界(信任边界)轻校验测试
// 覆盖: 参数拒绝→统一失败信封、合法路径委托到 service、
// roster 解析清洗、publish 双缓存失效、静默打印参数值域、
// CSV 导出写盘。深校验(状态机/量规)在 grading-service,不在此测。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

// 替身的参数与返回值写成宽类型: 各条用例要用不同形态的入参/返回值喂它
const mocks = vi.hoisted(() => ({
  win: {
    webContents: {
      print: vi.fn((_opts: unknown, cb: (ok: boolean, reason?: string) => void) => cb(true)),
      printToPDF: vi.fn(async () => new Uint8Array([1, 2, 3])),
    },
  },
  startGrading: vi.fn(async (..._args: unknown[]) => {}),
  regradePapers: vi.fn(async () => {}),
  abortGrading: vi.fn(() => true),
  runGradingAutopilot: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    ok: true,
    taskId: 't1',
  })),
  gradingService: {
    listTasks: vi.fn(async () => []),
    getTask: vi.fn(async (id: string): Promise<unknown> => ({ id, papers: [] })),
    createTask: vi.fn(async () => ({})),
    updateTask: vi.fn(async () => ({})),
    deleteTask: vi.fn(async () => {}),
    importPapers: vi.fn(async () => ({})),
    assignPaper: vi.fn(async () => ({})),
    removePaper: vi.fn(async () => ({})),
    appendPaperPages: vi.fn(async () => ({})),
    saveReview: vi.fn(async () => ({})),
    setStatus: vi.fn(async () => ({})),
    readPaperFile: vi.fn(async () => ''),
    publishTask: vi.fn(async () => ({ published: 0, skipped: [] })),
    replaceHomeworkRubric: vi.fn(async () => ({ id: 't1', status: 'ready' })),
    saveOverlayQuads: vi.fn(async () => ({})),
    saveOverlayPrintSettings: vi.fn(async () => ({})),
  },
  identifyUnassignedPapers: vi.fn(async () => ({
    assigned: 0,
    unresolved: 0,
    merged: 0,
    continuationMerged: 0,
    duplicates: [],
  })),
  detectQuadsForTask: vi.fn(async () => []),
  extractRubricFromSamples: vi.fn(async () => ({})),
  refineRubricStandards: vi.fn(async () => []),
  buildSummaryCsv: vi.fn(() => '\uFEFFcsv'),
  calibrateOverlayTemplate: vi.fn(async () => ({})),
  resolveUploadedFile: vi.fn(async (fileId: string) => ({
    path: `C:/uploads/${fileId}.jpg`,
    name: `${fileId}.jpg`,
    size: 3,
  })),
  printService: {
    printOverlay: vi.fn(async (): Promise<{ ok: boolean; reason?: string }> => ({ ok: true })),
    exportSummaryCsv: vi.fn(async () => ({
      downloadId: 'd1',
      fileName: 'summary.csv',
      mimeType: 'text/csv',
      bytes: 3,
      expiresAt: '2026-12-01T00:00:00.000Z',
      url: '/downloads/d1',
    })),
    exportPdf: vi.fn(async () => ({
      downloadId: 'd2',
      fileName: 'annotated.pdf',
      mimeType: 'application/pdf',
      bytes: 3,
      expiresAt: '2026-12-01T00:00:00.000Z',
      url: '/downloads/d2',
    })),
  },
  invalidateOnExamsWrite: vi.fn(),
  invalidateOnGradesWrite: vi.fn(),
  writeFile: vi.fn(async () => {}),
  atomicWrite: vi.fn(async () => {}),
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

vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  startGrading: mocks.startGrading,
  regradePapers: mocks.regradePapers,
  abortGrading: mocks.abortGrading,
}))
vi.mock('../../src/main/services/grading/autopilot', () => ({
  runGradingAutopilot: mocks.runGradingAutopilot,
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: mocks.gradingService,
}))
vi.mock('../../src/main/services/grading/identify-papers', () => ({
  identifyUnassignedPapers: mocks.identifyUnassignedPapers,
}))
vi.mock('../../src/main/services/grading/page-quad-detect', () => ({
  detectQuadsForTask: mocks.detectQuadsForTask,
}))
vi.mock('../../src/main/services/grading/rubric-extract', () => ({
  extractRubricFromSamples: mocks.extractRubricFromSamples,
}))
vi.mock('../../src/main/services/grading/rubric-refine', () => ({
  refineRubricStandards: mocks.refineRubricStandards,
}))
vi.mock('../../src/main/services/grading/summary-export', () => ({
  buildSummaryCsv: mocks.buildSummaryCsv,
}))
vi.mock('../../src/main/services/grading/template-calibrate', () => ({
  calibrateOverlayTemplate: mocks.calibrateOverlayTemplate,
}))
vi.mock('../../src/main/services/print-service', () => ({
  printService: mocks.printService,
}))
vi.mock('../../src/main/services/webui/file-plane', () => ({
  resolveUploadedFile: mocks.resolveUploadedFile,
}))
vi.mock('../../src/main/services/paths', () => ({
  resolveAppDataDir: () => 'C:/app-data',
}))
vi.mock('../../src/main/ipc/academic/cache', () => ({
  invalidateOnExamsWrite: mocks.invalidateOnExamsWrite,
  invalidateOnGradesWrite: mocks.invalidateOnGradesWrite,
}))
vi.mock('node:fs/promises', () => ({
  default: { writeFile: mocks.writeFile },
}))
// batch185: 导出改为原子写 —— 直接 writeFile 会先截断目标文件,写盘失败时
// 教师原来的好文件被毁、只剩半份 CSV/PDF。这里断言导出走 atomicWrite。
vi.mock('../../src/main/utils/atomic-write', () => ({
  atomicWrite: mocks.atomicWrite,
}))

import { createWebInvokeEvent } from '../../src/main/ipc/handle'
import { registerGradingHandlers } from '../../src/main/ipc/grading-handlers'
import * as IPC from '@shared/ipc-channels'

/** 失败信封断言: handleIpc 把 throw 转成 { success:false, error } */
async function expectRejected(channel: string, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  const r = (await fn({} as never, ...args)) as { success: boolean; error?: string }
  expect(r.success).toBe(false)
  expect(typeof r.error).toBe('string')
  return r
}

async function callOk<T>(channel: string, ...args: unknown[]): Promise<T> {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return (await fn({} as never, ...args)) as T
}

describe('grading-handlers IPC 边界', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    registerGradingHandlers(mocks.win as never)
  })

  it('getTask: 空/非字符串 taskId 拒绝;合法 id 委托 service', async () => {
    await expectRejected(IPC.IPC_GRADING_GET, '')
    await expectRejected(IPC.IPC_GRADING_GET, 42)
    const r = await callOk<{ success: boolean; data: { id: string } }>(IPC.IPC_GRADING_GET, 't1')
    expect(r.success).toBe(true)
    expect(r.data.id).toBe('t1')
    expect(mocks.gradingService.getTask).toHaveBeenCalledWith('t1')
  })

  it('setStatus: 非法状态拒绝,合法状态委托', async () => {
    const bad = await expectRejected(IPC.IPC_GRADING_SET_STATUS, 't1', 'hacked')
    expect(bad.error).toContain('非法状态')
    const r = await callOk<{ success: boolean }>(IPC.IPC_GRADING_SET_STATUS, 't1', 'review')
    expect(r.success).toBe(true)
    expect(mocks.gradingService.setStatus).toHaveBeenCalledWith('t1', 'review')
  })

  it('regrade: paperIds 空/超 200/含非字符串拒绝;合法则委托 regradePapers', async () => {
    await expectRejected(IPC.IPC_GRADING_REGRADE, 't1', [])
    await expectRejected(IPC.IPC_GRADING_REGRADE, 't1', Array.from({ length: 201 }, () => 'p'))
    await expectRejected(IPC.IPC_GRADING_REGRADE, 't1', ['ok', 5])
    const r = await callOk<{ success: boolean }>(IPC.IPC_GRADING_REGRADE, 't1', ['p1', 'p2'])
    expect(r.success).toBe(true)
    expect(mocks.regradePapers).toHaveBeenCalledWith('t1', ['p1', 'p2'], mocks.win)
  })

  it('run: roster 缺省为空数组;脏名单被清洗(trim/过滤空名/过滤空别名)', async () => {
    await callOk(IPC.IPC_GRADING_RUN, 't1')
    expect(mocks.startGrading).toHaveBeenCalledWith('t1', mocks.win, [])

    await callOk(IPC.IPC_GRADING_RUN, 't1', [
      { name: '  张三  ', aliases: ['三儿', '', 7] },
      { name: '   ' },
      'not-an-object',
      { name: '李四' },
    ])
    const roster = mocks.startGrading.mock.lastCall?.[2] as Array<{
      name: string
      aliases?: string[]
    }>
    expect(roster).toEqual([
      { name: '张三', aliases: ['三儿'] },
      { name: '李四' },
    ])
  })

  it('autopilot: 不是对象 / 任务名空 / 没选作业 / 非法任务类型 / 非法批改模式 都拒绝, 不进编排', async () => {
    await expectRejected(IPC.IPC_GRADING_AUTOPILOT, 'x')
    const noName = await expectRejected(IPC.IPC_GRADING_AUTOPILOT, {
      name: '  ',
      kind: 'exam',
      homeworkRefs: ['C:/tmp/a.jpg'],
    })
    expect(noName.error).toContain('任务名')
    await expectRejected(IPC.IPC_GRADING_AUTOPILOT, { name: '周测', kind: 'exam', homeworkRefs: [] })
    await expectRejected(IPC.IPC_GRADING_AUTOPILOT, {
      name: '周测',
      kind: 'quiz',
      homeworkRefs: ['C:/tmp/a.jpg'],
    })
    await expectRejected(IPC.IPC_GRADING_AUTOPILOT, {
      name: '周测',
      kind: 'exam',
      homeworkRefs: ['C:/tmp/a.jpg'],
      gradingStrategy: 'turbo',
    })
    expect(mocks.runGradingAutopilot).not.toHaveBeenCalled()
  })

  it('autopilot: 合法入参交给编排, 窗口一并传(桌面通知点开时叫到前面); 回执原样返回', async () => {
    mocks.runGradingAutopilot.mockResolvedValueOnce({
      ok: false,
      taskId: 't1',
      taskName: '周测',
      stage: 'run',
      error: '批改模型不存在',
      hint: 'x',
    })
    const r = await callOk<{ success: boolean; data: { ok: boolean; taskId: string } }>(
      IPC.IPC_GRADING_AUTOPILOT,
      {
        name: '周测',
        kind: 'exam',
        homeworkRefs: [{ path: 'C:/tmp/a.jpg', name: 'a.jpg' }],
        sampleRefs: ['C:/tmp/原卷.pdf'],
        className: '一班',
        gradingStrategy: 'extreme',
        extremeConfirmed: true,
      },
    )
    expect(r).toMatchObject({ success: true, data: { ok: false, taskId: 't1', stage: 'run' } })
    expect(mocks.runGradingAutopilot).toHaveBeenCalledWith(
      {
        name: '周测',
        kind: 'exam',
        samplePaths: ['C:/tmp/原卷.pdf'],
        homeworkPaths: ['C:/tmp/a.jpg'],
        className: '一班',
        gradingStrategy: 'extreme',
        extremeConfirmed: true,
      },
      undefined,
      mocks.win,
    )
  })

  it('autopilot: extremeConfirmed 只认字面 true; 作业要求只给日常作业', async () => {
    await callOk(IPC.IPC_GRADING_AUTOPILOT, {
      name: '周测',
      kind: 'exam',
      homeworkRefs: ['C:/tmp/a.jpg'],
      sampleRefs: ['C:/tmp/原卷.pdf'],
      extremeConfirmed: 'yes',
      homeworkBrief: '不该给考试卷',
    })
    expect(mocks.runGradingAutopilot).toHaveBeenLastCalledWith(
      {
        name: '周测',
        kind: 'exam',
        samplePaths: ['C:/tmp/原卷.pdf'],
        homeworkPaths: ['C:/tmp/a.jpg'],
        extremeConfirmed: false,
      },
      undefined,
      mocks.win,
    )
    await callOk(IPC.IPC_GRADING_AUTOPILOT, {
      name: '练习册',
      kind: 'homework',
      homeworkRefs: ['C:/tmp/a.jpg'],
      homeworkBrief: ' 第 12 页 ',
    })
    expect(mocks.runGradingAutopilot).toHaveBeenLastCalledWith(
      {
        name: '练习册',
        kind: 'homework',
        samplePaths: [],
        homeworkPaths: ['C:/tmp/a.jpg'],
        homeworkBrief: '第 12 页',
        extremeConfirmed: false,
      },
      undefined,
      mocks.win,
    )
  })

  it('autopilot: 编排在建任务之前抛的错变成失败信封', async () => {
    mocks.runGradingAutopilot.mockRejectedValueOnce(new Error('找不到文件或文件夹: C:/nope'))
    const r = await expectRejected(IPC.IPC_GRADING_AUTOPILOT, {
      name: '周测',
      kind: 'exam',
      homeworkRefs: ['C:/nope'],
      sampleRefs: ['C:/tmp/原卷.pdf'],
    })
    expect(r.error).toContain('找不到文件或文件夹')
  })

  it('Web autopilot: 不收主机路径; 上传的 fileId 解析成路径后交给编排', async () => {
    const event = createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'c1' })
    const invoke = async (input: unknown) => handlers.get(IPC.IPC_GRADING_AUTOPILOT)?.(event, input)
    expect(
      await invoke({ name: '周测', kind: 'homework', homeworkRefs: ['C:/tmp/a.jpg'] }),
    ).toMatchObject({ success: false })
    expect(mocks.resolveUploadedFile).not.toHaveBeenCalled()
    expect(
      await invoke({
        name: '周测',
        kind: 'homework',
        homeworkRefs: [{ fileId: 'f_a' }, { fileId: 'f_b', name: '作业.jpg' }],
      }),
    ).toMatchObject({ success: true })
    expect(mocks.runGradingAutopilot).toHaveBeenLastCalledWith(
      {
        name: '周测',
        kind: 'homework',
        samplePaths: [],
        homeworkPaths: ['C:/uploads/f_a.jpg', 'C:/uploads/f_b.jpg'],
        extremeConfirmed: false,
      },
      undefined,
      mocks.win,
    )
  })

  it('桌面主窗口(内部宿主)的 autopilot: 系统选文件夹框选出的文件夹按主机路径收下; 原卷照旧只认上传的 fileId', async () => {
    const event = createWebInvokeEvent(() => {}, {
      principal: 'host',
      surface: 'internal-host',
      clientId: 'c9',
    })
    const invoke = async (input: unknown) => handlers.get(IPC.IPC_GRADING_AUTOPILOT)?.(event, input)
    expect(
      await invoke({
        name: '周测',
        kind: 'homework',
        homeworkRefs: [{ path: 'D:/作业/九班' }, { fileId: 'f_a' }],
      }),
    ).toMatchObject({ success: true })
    expect(mocks.runGradingAutopilot).toHaveBeenLastCalledWith(
      {
        name: '周测',
        kind: 'homework',
        samplePaths: [],
        homeworkPaths: ['D:/作业/九班', 'C:/uploads/f_a.jpg'],
        extremeConfirmed: false,
      },
      undefined,
      mocks.win,
    )
    // 原卷不走系统的选文件夹框: 给了主机路径照旧拒绝, 也不去解析上传
    mocks.resolveUploadedFile.mockClear()
    expect(
      await invoke({
        name: '周测',
        kind: 'exam',
        homeworkRefs: [{ fileId: 'f_a' }],
        sampleRefs: [{ path: 'D:/原卷.pdf' }],
      }),
    ).toMatchObject({ success: false, error: expect.stringContaining('fileId') })
    expect(mocks.resolveUploadedFile).not.toHaveBeenCalled()
  })

  it('远程面(手机 / 局域网浏览器)的 autopilot: 作业里夹带主机路径整单拒绝, 不解析上传也不进编排', async () => {
    const event = createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'c1' })
    mocks.runGradingAutopilot.mockClear()
    expect(
      await handlers.get(IPC.IPC_GRADING_AUTOPILOT)?.(event, {
        name: '周测',
        kind: 'homework',
        homeworkRefs: [{ fileId: 'f_a' }, { path: 'D:/作业/九班' }],
      }),
    ).toMatchObject({ success: false })
    expect(mocks.resolveUploadedFile).not.toHaveBeenCalled()
    expect(mocks.runGradingAutopilot).not.toHaveBeenCalled()
  })

  it('identifyPapers: 空名单拒绝;合法名单委托(已解析)', async () => {
    await expectRejected(IPC.IPC_GRADING_IDENTIFY_PAPERS, 't1', [])
    await expectRejected(IPC.IPC_GRADING_IDENTIFY_PAPERS, 't1', [{ name: '' }])
    const r = await callOk<{ success: boolean }>(IPC.IPC_GRADING_IDENTIFY_PAPERS, 't1', [
      { name: '王五' },
    ])
    expect(r.success).toBe(true)
    expect(mocks.identifyUnassignedPapers).toHaveBeenCalledWith('t1', [{ name: '王五' }])
  })

  it('publish: 成功后学业双缓存失效,学生名列表过滤 null', async () => {
    mocks.gradingService.getTask.mockResolvedValueOnce({
      id: 't1',
      papers: [
        { studentName: '张三' },
        { studentName: null },
        { studentName: '李四' },
      ],
    })
    const r = await callOk<{ success: boolean }>(IPC.IPC_GRADING_PUBLISH, 't1')
    expect(r.success).toBe(true)
    expect(mocks.invalidateOnExamsWrite).toHaveBeenCalledTimes(1)
    expect(mocks.invalidateOnGradesWrite).toHaveBeenCalledWith(['张三', '李四'])
  })

  it('extractRubric: paths 空/超 8/含非字符串拒绝', async () => {
    await expectRejected(IPC.IPC_GRADING_EXTRACT_RUBRIC, [])
    await expectRejected(IPC.IPC_GRADING_EXTRACT_RUBRIC, Array.from({ length: 9 }, () => 'x'))
    await expectRejected(IPC.IPC_GRADING_EXTRACT_RUBRIC, ['ok', ''])
    const r = await callOk<{ success: boolean }>(IPC.IPC_GRADING_EXTRACT_RUBRIC, ['a.jpg'])
    expect(r.success).toBe(true)
    expect(mocks.extractRubricFromSamples).toHaveBeenCalledWith(['a.jpg'])
  })

  it('silentPrint: 非法 order/duplexMode 拒绝;合法时委托隐藏任务打印服务', async () => {
    await expectRejected(IPC.IPC_GRADING_OVERLAY_SILENT_PRINT, 't1', { order: 'random' })
    await expectRejected(IPC.IPC_GRADING_OVERLAY_SILENT_PRINT, 't1', { duplexMode: 'both' })
    const r = await callOk<{ success: boolean; data: { ok: boolean } }>(
      IPC.IPC_GRADING_OVERLAY_SILENT_PRINT,
      't1',
      { duplexMode: 'longEdge' },
    )
    expect(r).toEqual({ success: true, data: { ok: true } })
    expect(mocks.printService.printOverlay).toHaveBeenCalledWith('t1', expect.objectContaining({
      duplexMode: 'longEdge',
    }))
    expect(mocks.win.webContents.print).not.toHaveBeenCalled()
  })

  it('exportSummaryCsv: 拒绝主机路径;合法文件名委托 Host 下载任务', async () => {
    await expectRejected(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV, 't1', { filePath: '' })
    await expectRejected(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV, 't1', { filePath: 'C:/out/a.csv' })
    const r = await callOk<{ success: boolean; data: { downloadId: string; url: string } }>(
      IPC.IPC_GRADING_EXPORT_SUMMARY_CSV,
      't1',
      { fileName: 'summary.csv' },
    )
    expect(r.data.url).toBe('/downloads/d1')
    expect(mocks.printService.exportSummaryCsv).toHaveBeenCalledWith('t1', 'summary.csv', 'local', [])
    expect(mocks.atomicWrite).not.toHaveBeenCalled()
  })

  it('exportSummaryCsv: 名单去空白/去重、丢掉非字符串与超长项后交给导出;没给名单就是空数组', async () => {
    await callOk(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV, 't1', {
      rosterNames: [' 张三 ', '', '张三', 42, 'x'.repeat(101), '李四'],
    })
    expect(mocks.printService.exportSummaryCsv).toHaveBeenLastCalledWith(
      't1',
      undefined,
      'local',
      ['张三', '李四'],
    )
    // 名单不是数组(脏输入)当作没给,不能让导出整体失败
    await callOk(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV, 't1', { rosterNames: '张三' })
    expect(mocks.printService.exportSummaryCsv).toHaveBeenLastCalledWith('t1', undefined, 'local', [])
  })

  it('replaceRubric: taskId 空/非字符串、rubric 非数组拒绝;合法则委托 service 并带回任务', async () => {
    await expectRejected(IPC.IPC_GRADING_REPLACE_RUBRIC, '', [{ id: 'q-1' }])
    await expectRejected(IPC.IPC_GRADING_REPLACE_RUBRIC, 42, [{ id: 'q-1' }])
    await expectRejected(IPC.IPC_GRADING_REPLACE_RUBRIC, 't1', { id: 'q-1' })
    await expectRejected(IPC.IPC_GRADING_REPLACE_RUBRIC, 't1', 'q-1')
    expect(mocks.gradingService.replaceHomeworkRubric).not.toHaveBeenCalled()

    const rubric = [{ id: 'q-1', title: '第 1 题', fullMark: 10, order: 1 }]
    const r = await callOk<{ success: boolean; data: { status: string } }>(
      IPC.IPC_GRADING_REPLACE_RUBRIC,
      't1',
      rubric,
    )
    expect(mocks.gradingService.replaceHomeworkRubric).toHaveBeenCalledWith('t1', rubric)
    expect(r.data.status).toBe('ready')
  })

  // 防呆: fullMark=0/负数/null 经 Number() 都是"有限数"被放行,
  // rubric-refine 产 0 分题或正"扣分点",白耗模型调用。必须拒绝非正数。
  it('refineRubric: fullMark 非正数/非数拒绝,正数放行', async () => {
    const q = (fullMark: unknown) => ({ id: 'q-1', title: '计算题', fullMark })
    await expectRejected(IPC.IPC_GRADING_REFINE_RUBRIC, [q(0)])
    await expectRejected(IPC.IPC_GRADING_REFINE_RUBRIC, [q(-5)])
    await expectRejected(IPC.IPC_GRADING_REFINE_RUBRIC, [q(null)])
    await expectRejected(IPC.IPC_GRADING_REFINE_RUBRIC, [q('abc')])
    await expectRejected(IPC.IPC_GRADING_REFINE_RUBRIC, [q(Number.NaN)])
    const r = await callOk<{ success: boolean }>(IPC.IPC_GRADING_REFINE_RUBRIC, [q(20)])
    expect(r.success).toBe(true)
    expect(mocks.refineRubricStandards).toHaveBeenCalled()
  })

  it('exportAnnotatedPdf: 拒绝主机路径/非法 duplex;合法选项委托 Host PDF 任务', async () => {
    await expectRejected(IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF, 't1', undefined)
    await expectRejected(IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF, 't1', { filePath: 'C:/out/a.pdf' })
    await expectRejected(IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF, 't1', {
      fileName: 'a.pdf',
      duplexMode: 'both',
    })
    const r = await callOk<{ data: { downloadId: string; url: string } }>(
      IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF,
      't1',
      { fileName: 'a.pdf', paperSpecId: 'b5', duplexMode: 'simplex', mode: 'report' },
    )
    expect(r.data.url).toBe('/downloads/d2')
    expect(mocks.printService.exportPdf).toHaveBeenCalledWith('t1', expect.objectContaining({
      fileName: 'a.pdf',
      paperSpecId: 'b5',
      duplexMode: 'simplex',
      mode: 'report',
    }), 'local')
    expect(mocks.win.webContents.printToPDF).not.toHaveBeenCalled()
    expect(mocks.atomicWrite).not.toHaveBeenCalled()
  })
})

// batch 271 — 剩下的入口:任务 CRUD、指派 / 移除 / 合并、复核、读扫描件、套打回写。
// 这些 handler 经本机 HTTPS WebUI 也能调到(网关复用同一份注册表),边界上每个参数都要有拒绝路径。
describe('grading-handlers IPC 边界 — CRUD 与套打回写', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    registerGradingHandlers(mocks.win as never)
  })

  it('list: 直接给 service 的列表', async () => {
    mocks.gradingService.listTasks.mockResolvedValueOnce([{ id: 't1' }] as never)
    const r = await callOk<{ success: boolean; data: unknown[] }>(IPC.IPC_GRADING_LIST)
    expect(r).toEqual({ success: true, data: [{ id: 't1' }] })
  })

  it('create: 非对象拒绝;对象原样交给 service(深校验在 service)', async () => {
    await expectRejected(IPC.IPC_GRADING_CREATE, null)
    await expectRejected(IPC.IPC_GRADING_CREATE, 'x')
    await expectRejected(IPC.IPC_GRADING_CREATE, [1])
    const input = { title: '期中' }
    const r = await callOk<{ success: boolean; data: unknown }>(IPC.IPC_GRADING_CREATE, input)
    expect(r).toEqual({ success: true, data: {} })
    expect(mocks.gradingService.createTask).toHaveBeenCalledWith(input)
  })

  it('update: taskId 空/非字符串、patch 非对象拒绝;合法则委托', async () => {
    await expectRejected(IPC.IPC_GRADING_UPDATE, '', { title: 'x' })
    await expectRejected(IPC.IPC_GRADING_UPDATE, 7, { title: 'x' })
    await expectRejected(IPC.IPC_GRADING_UPDATE, 't1', null)
    await expectRejected(IPC.IPC_GRADING_UPDATE, 't1', 'patch')
    // 数组也是 typeof 'object':「patch 必须是对象」要拦得住
    await expectRejected(IPC.IPC_GRADING_UPDATE, 't1', [])
    const patch = { title: '期末' }
    await callOk(IPC.IPC_GRADING_UPDATE, 't1', patch)
    expect(mocks.gradingService.updateTask).toHaveBeenCalledWith('t1', patch)
  })

  it('delete: taskId 校验;委托后只回 { success: true }', async () => {
    await expectRejected(IPC.IPC_GRADING_DELETE, undefined)
    const r = await callOk<Record<string, unknown>>(IPC.IPC_GRADING_DELETE, 't1')
    expect(r).toEqual({ success: true })
    expect(mocks.gradingService.deleteTask).toHaveBeenCalledWith('t1')
  })

  it('importPapers: taskId 空、batches 非数组拒绝;合法则原样委托', async () => {
    await expectRejected(IPC.IPC_GRADING_IMPORT_PAPERS, '', [])
    await expectRejected(IPC.IPC_GRADING_IMPORT_PAPERS, 't1', { files: [] })
    const batches = [{ files: ['a.jpg'] }]
    await callOk(IPC.IPC_GRADING_IMPORT_PAPERS, 't1', batches)
    expect(mocks.gradingService.importPapers).toHaveBeenCalledWith('t1', [
      { files: [{ path: 'a.jpg' }] },
    ])
  })

  it('assignPaper: taskId/paperId 非字符串、studentName 既非字符串也非 null 拒绝;null(取消指派)与字符串都放行', async () => {
    await expectRejected(IPC.IPC_GRADING_ASSIGN_PAPER, 't1', 9, '张三')
    await expectRejected(IPC.IPC_GRADING_ASSIGN_PAPER, null, 'p1', '张三')
    await expectRejected(IPC.IPC_GRADING_ASSIGN_PAPER, 't1', 'p1', 42)
    await expectRejected(IPC.IPC_GRADING_ASSIGN_PAPER, 't1', 'p1', undefined)
    await callOk(IPC.IPC_GRADING_ASSIGN_PAPER, 't1', 'p1', '张三')
    await callOk(IPC.IPC_GRADING_ASSIGN_PAPER, 't1', 'p1', null)
    expect(mocks.gradingService.assignPaper.mock.calls).toEqual([
      ['t1', 'p1', '张三'],
      ['t1', 'p1', null],
    ])
  })

  it('removePaper / mergePapers: id 非字符串拒绝;合法则委托', async () => {
    await expectRejected(IPC.IPC_GRADING_REMOVE_PAPER, 't1', 1)
    await callOk(IPC.IPC_GRADING_REMOVE_PAPER, 't1', 'p1')
    expect(mocks.gradingService.removePaper).toHaveBeenCalledWith('t1', 'p1')

    await expectRejected(IPC.IPC_GRADING_MERGE_PAPERS, 't1', 'a1', null)
    await callOk(IPC.IPC_GRADING_MERGE_PAPERS, 't1', 'a1', 's1')
    expect(mocks.gradingService.appendPaperPages).toHaveBeenCalledWith('t1', 'a1', 's1')
  })

  it('saveReview: review 或 review.questions 不是对象拒绝;合法则委托', async () => {
    await expectRejected(IPC.IPC_GRADING_SAVE_REVIEW, 't1', 'p1', 'nope')
    await expectRejected(IPC.IPC_GRADING_SAVE_REVIEW, 't1', 'p1', { questions: [] })
    await expectRejected(IPC.IPC_GRADING_SAVE_REVIEW, 't1', 'p1', {})
    const review = { questions: { 'q-1': { score: 5 } } }
    await callOk(IPC.IPC_GRADING_SAVE_REVIEW, 't1', 'p1', review)
    expect(mocks.gradingService.saveReview).toHaveBeenCalledWith('t1', 'p1', review)
  })

  it('abort: 返回 abortGrading 的结果', async () => {
    mocks.abortGrading.mockReturnValueOnce(false)
    const r = await callOk<{ success: boolean; data: boolean }>(IPC.IPC_GRADING_ABORT, 't1')
    expect(r).toEqual({ success: true, data: false })
    expect(mocks.abortGrading).toHaveBeenCalledWith('t1')
  })

  it('readFile: taskId/storedName 非字符串或非本任务文件拒绝;合法则委托', async () => {
    await expectRejected(IPC.IPC_GRADING_READ_FILE, 't1', 3)
    await expectRejected(IPC.IPC_GRADING_READ_FILE, null, 'a.jpg')
    mocks.gradingService.getTask.mockResolvedValueOnce({ id: 't1', papers: [{ files: [{ storedName: 'a.jpg' }] }] } as never)
    await callOk(IPC.IPC_GRADING_READ_FILE, 't1', 'a.jpg')
    expect(mocks.gradingService.readPaperFile).toHaveBeenCalledWith('t1', 'a.jpg')

    mocks.gradingService.getTask.mockResolvedValueOnce({ id: 't1', papers: [] } as never)
    await expectRejected(IPC.IPC_GRADING_READ_FILE, 't1', 'other.jpg')
    expect(mocks.gradingService.readPaperFile).toHaveBeenCalledTimes(1)
  })

  it('detectQuads: 默认带 AI 兜底;显式关掉才只跑本地 CV;结果带上最新任务', async () => {
    mocks.gradingService.getTask.mockResolvedValue({ id: 't1', papers: [] } as never)
    const task = { id: 't1', papers: [] }
    const first = await callOk<{ data: { task: unknown; results: unknown[] } }>(
      IPC.IPC_GRADING_DETECT_QUADS,
      't1',
    )
    expect(mocks.detectQuadsForTask).toHaveBeenLastCalledWith('t1', { useAiFallback: true })
    expect(first.data).toEqual({ task, results: [] })

    await callOk(IPC.IPC_GRADING_DETECT_QUADS, 't1', { useAiFallback: false })
    expect(mocks.detectQuadsForTask).toHaveBeenLastCalledWith('t1', { useAiFallback: false })

    await callOk(IPC.IPC_GRADING_DETECT_QUADS, 't1', 'junk')
    expect(mocks.detectQuadsForTask).toHaveBeenLastCalledWith('t1', { useAiFallback: true })
  })

  it('saveQuads: taskId/paperId 非字符串、quads 空/非数组拒绝;合法则委托', async () => {
    await expectRejected(IPC.IPC_GRADING_SAVE_QUADS, 't1', 5, [null])
    await expectRejected(IPC.IPC_GRADING_SAVE_QUADS, 't1', 'p1', [])
    await expectRejected(IPC.IPC_GRADING_SAVE_QUADS, 't1', 'p1', 'quads')
    const quads = [null, null]
    await callOk(IPC.IPC_GRADING_SAVE_QUADS, 't1', 'p1', quads)
    expect(mocks.gradingService.saveOverlayQuads).toHaveBeenCalledWith('t1', 'p1', quads)
  })

  it('saveOverlayPrint: taskId 空、patch 非对象拒绝;合法则委托', async () => {
    await expectRejected(IPC.IPC_GRADING_SAVE_OVERLAY_PRINT, '', { paperSpecId: 'a4' })
    await expectRejected(IPC.IPC_GRADING_SAVE_OVERLAY_PRINT, 't1', 'a4')
    await expectRejected(IPC.IPC_GRADING_SAVE_OVERLAY_PRINT, 't1', [])
    const patch = { paperSpecId: 'a4' }
    await callOk(IPC.IPC_GRADING_SAVE_OVERLAY_PRINT, 't1', patch)
    expect(mocks.gradingService.saveOverlayPrintSettings).toHaveBeenCalledWith('t1', patch)
  })

  it('calibrateTemplate: taskId 空、paths 空/超 8/含非字符串拒绝;合法则标定并带上最新任务', async () => {
    await expectRejected(IPC.IPC_GRADING_CALIBRATE_TEMPLATE, '', ['a.jpg'])
    await expectRejected(IPC.IPC_GRADING_CALIBRATE_TEMPLATE, 't1', [])
    await expectRejected(IPC.IPC_GRADING_CALIBRATE_TEMPLATE, 't1', ['a.jpg', ''])
    await expectRejected(
      IPC.IPC_GRADING_CALIBRATE_TEMPLATE,
      't1',
      Array.from({ length: 9 }, () => 'x.jpg'),
    )
    mocks.gradingService.getTask.mockResolvedValue({ id: 't1', papers: [] } as never)
    const r = await callOk<{ data: { task: unknown; result: unknown } }>(
      IPC.IPC_GRADING_CALIBRATE_TEMPLATE,
      't1',
      ['a.jpg'],
    )
    expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledWith('t1', ['a.jpg'])
    expect(r.data).toEqual({ task: { id: 't1', papers: [] }, result: {} })
  })

  it('silentPrint: 打印服务失败如实带回 data.ok', async () => {
    mocks.printService.printOverlay.mockResolvedValueOnce({ ok: false, reason: 'printer unavailable' })
    const r = await callOk<{ success: boolean; data: { ok: boolean; reason?: string } }>(
      IPC.IPC_GRADING_OVERLAY_SILENT_PRINT,
      't1',
      { deviceName: 'HP', order: 'name-asc' },
    )
    expect(r).toEqual({ success: true, data: { ok: false, reason: 'printer unavailable' } })
    expect(mocks.printService.printOverlay).toHaveBeenCalledWith('t1', expect.objectContaining({
      deviceName: 'HP',
      order: 'name-asc',
    }))
    expect(mocks.win.webContents.print).not.toHaveBeenCalled()
  })

  it.each([
    [IPC.IPC_GRADING_IMPORT_PAPERS, ['t1', [{ files: [{ path: '/host/secret.pdf' }] }]]],
    [IPC.IPC_GRADING_EXTRACT_RUBRIC, [['/host/secret.pdf']]],
    [IPC.IPC_GRADING_CALIBRATE_TEMPLATE, ['t1', ['/host/secret.pdf']]],
  ])('Web 上传拒绝主机路径 %s', async (channel, args) => {
    const fn = handlers.get(channel)
    if (!fn) throw new Error(`handler not registered: ${channel}`)
    const result = await fn(createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'c1' }), ...args)
    expect(result).toMatchObject({ success: false, error: expect.any(String) })
    expect(mocks.resolveUploadedFile).not.toHaveBeenCalled()
  })

  it('Web import/extract/calibrate: 合法 fileId 解析后放行,不再二次拒绝', async () => {
    const event = createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'c1' })
    const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)?.(event, ...args)
    expect(await invoke(IPC.IPC_GRADING_IMPORT_PAPERS, 't1', [{ files: [{ fileId: 'f_a' }] }])).toMatchObject({ success: true })
    expect(mocks.gradingService.importPapers).toHaveBeenCalledWith('t1', [
      { files: [{ path: 'C:/uploads/f_a.jpg', name: 'f_a.jpg' }] },
    ])
    expect(await invoke(IPC.IPC_GRADING_EXTRACT_RUBRIC, [{ fileId: 'f_b' }])).toMatchObject({ success: true })
    expect(mocks.extractRubricFromSamples).toHaveBeenCalledWith(['C:/uploads/f_b.jpg'])
    expect(await invoke(IPC.IPC_GRADING_CALIBRATE_TEMPLATE, 't1', [{ fileId: 'f_c' }])).toMatchObject({ success: true })
    expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledWith('t1', ['C:/uploads/f_c.jpg'])
    expect(mocks.resolveUploadedFile).toHaveBeenCalledWith('f_a', {
      ownerClientId: 'c1',
      uploadsDir: expect.stringContaining('webui-uploads'),
    })
  })

  it('Web read-paper-file 是任务作用域业务读取,不依赖 native-device', async () => {
    mocks.gradingService.getTask.mockResolvedValueOnce({ id: 't1', papers: [{ files: [{ storedName: 'a.jpg' }] }] } as never)
    const event = createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'c1' })
    const result = await handlers.get(IPC.IPC_GRADING_READ_FILE)?.(event, 't1', 'a.jpg')
    expect(result).toMatchObject({ success: true })
    expect(mocks.gradingService.readPaperFile).toHaveBeenCalledWith('t1', 'a.jpg')
  })

  it('Web CSV/PDF 导出返回受控下载 ticket,不写主机路径', async () => {
    const event = createWebInvokeEvent(() => {}, { principal: 'teacher', clientId: 'c1' })
    const csv = await handlers.get(IPC.IPC_GRADING_EXPORT_SUMMARY_CSV)?.(event, 't1', { fileName: 'summary.csv' })
    const pdf = await handlers.get(IPC.IPC_GRADING_EXPORT_ANNOTATED_PDF)?.(event, 't1', { fileName: 'a.pdf' })
    expect(csv).toMatchObject({ success: true, data: { url: '/downloads/d1' } })
    expect(pdf).toMatchObject({ success: true, data: { url: '/downloads/d2' } })
    expect(mocks.atomicWrite).not.toHaveBeenCalled()
  })
})

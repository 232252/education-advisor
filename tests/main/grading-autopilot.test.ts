// =============================================================
// grading/autopilot — 一键全包编排(页面「完全交给 AI」与对话工具共用)
//
// 契约(ADR 0021 第 1–5 条):
//   - 输入有问题(任务名空、考试卷没有原卷、作业路径找不到 / 文件夹里没有作业、非法模式、名册坏了、
//     双评缺第二模型、极致模式没确认)在建任务之前抛错, 不留半截任务;
//   - 建好任务之后任何一步失败都不抛错丢下任务, 返回 ok:false + 任务号 + 停在哪一步 + 原因;
//   - 答案卷可选: 考试卷必须有; 日常作业可以不给(开批时 AI 拟定标准), 给了照旧从原卷抽;
//   - 批改模式缺省: 考试卷 standard / 日常作业 fast;
//   - 作业路径可以是文件夹: 按文件名自然顺序展开里面受支持的文件, 不递归;
//   - 极致模式的费用确认永远保留: 只有调用方明确说「页面上已经确认过」才跳过教师确认框;
//     而且排在路径校验之后 —— 路径有问题时不该让教师先点一次费用确认。
// 依赖(grading-service/identify/rubric-extract/pipeline/eaa-bridge)全部 mock; 路径展开用真实临时目录。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GradingTask } from '@shared/types'
import { tempDirAsync } from './helpers/temp-dir'

const settingsState = vi.hoisted(() => ({
  grading: { provider2: 'p', model2: 'm' } as { provider2?: string; model2?: string },
}))

const mocks = vi.hoisted(() => {
  const task: GradingTask = {
    id: 'grading-ap-1',
    name: '一键全包',
    semester: '2026-2027-1',
    status: 'draft',
    rubric: [],
    papers: [
      {
        id: 'paper-ap-1',
        studentName: '张三',
        files: [{ name: 'a.jpg', storedName: 'a.jpg', mime: 'image/jpeg', bytes: 8 }],
        uploadedAt: '2026-12-10T00:00:00Z',
        status: 'pending',
      },
    ],
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  }
  return {
    task,
    // 名单缺省为空(不识别); 需要认人的用例自己给学生
    execute: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
      success: true,
      data: { students: [] },
    })),
    createTask: vi.fn(async () => task),
    updateTask: vi.fn(async () => task),
    importPapers: vi.fn(async (..._args: unknown[]) => task),
    getTask: vi.fn(async () => task),
    setStatus: vi.fn(async () => ({ ...task, status: 'ready' })),
    identify: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
      assigned: 1,
      unresolved: 0,
      merged: 0,
      duplicates: [],
    })),
    extract: vi.fn(async () => [{ title: '一、计算', fullMark: 10 }]),
    startGrading: vi.fn(async () => undefined),
  }
})

vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: { execute: mocks.execute } }))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: {
    createTask: mocks.createTask,
    updateTask: mocks.updateTask,
    importPapers: mocks.importPapers,
    getTask: mocks.getTask,
    setStatus: mocks.setStatus,
  },
}))
vi.mock('../../src/main/services/grading/identify-papers', () => ({
  identifyUnassignedPapers: mocks.identify,
}))
vi.mock('../../src/main/services/grading/rubric-extract', () => ({
  extractRubricFromSamples: mocks.extract,
}))
vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  startGrading: mocks.startGrading,
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ grading: settingsState.grading }),
  },
}))

import { startGradingFromFiles } from '../../src/main/services/grading/batch-from-files'
import { runGradingAutopilot } from '../../src/main/services/grading/autopilot'
import { DUAL_MODEL_MISSING } from '../../src/main/services/grading/dual-model-guard'
import {
  resetTeacherConfirmForTests,
  resolveTeacherConfirm,
  setTeacherConfirmSender,
} from '../../src/main/services/teacher-confirm'

/** 造一个真实文件夹(可带子目录, 传 'sub/x.jpg'); 目录由 tempDirAsync 登记, 当前用例结束后统一删掉 */
async function makeFolder(files: string[]): Promise<string> {
  const dir = await tempDirAsync('ea-autopilot-')
  for (const file of files) {
    const target = path.join(dir, file)
    await fsp.mkdir(path.dirname(target), { recursive: true })
    await fsp.writeFile(target, 'x')
  }
  return dir
}

/** 路径校验在极致模式的费用确认之前: 能走到确认这一步的用例都要有一份真实存在的作业 */
async function examInput(): Promise<{ name: string; samplePaths: string[]; homeworkPaths: string[] }> {
  const dir = await makeFolder(['作业.zip'])
  return { name: '数学周测', samplePaths: ['C:/tmp/原卷.pdf'], homeworkPaths: [path.join(dir, '作业.zip')] }
}

/** 只有输入不对、还没到路径校验的用例用假路径 */
const EXAM = { name: '数学周测', samplePaths: ['C:/tmp/原卷.pdf'], homeworkPaths: ['C:/tmp/作业.zip'] }

afterEach(() => {
  vi.clearAllMocks()
  resetTeacherConfirmForTests()
  settingsState.grading = { provider2: 'p', model2: 'm' }
})

describe('runGradingAutopilot — 输入有问题就在建任务之前拦下', () => {
  it.each([
    ['任务名为空', { ...EXAM, name: '   ' }, '任务名不能为空'],
    ['考试卷没有原卷', { ...EXAM, samplePaths: [] }, '原卷'],
    ['明说是考试卷却没有原卷', { ...EXAM, kind: 'exam' as const, samplePaths: [] }, '考试卷需要原卷'],
    ['既没给原卷也没说任务类型', { name: '不知道是什么', homeworkPaths: ['C:/tmp/a.jpg'] }, '日常作业'],
    ['非法任务类型', { ...EXAM, kind: 'quiz' as never }, '非法任务类型'],
    ['非法批改模式', { ...EXAM, gradingStrategy: 'turbo' as never }, '非法批改模式'],
    ['没有作业', { ...EXAM, homeworkPaths: [] }, '学生作业'],
    ['作业路径找不到', { ...EXAM, homeworkPaths: ['C:/tmp/根本不存在的目录或文件.zip'] }, '找不到'],
    ['花名册格式不支持', { ...EXAM, rosterPaths: ['C:/tmp/roster.docx'] }, '不支持的名册格式'],
  ])('%s: 抛错且不建任务', async (_label, input, message) => {
    await expect(runGradingAutopilot(input)).rejects.toThrow(message)
    expect(mocks.createTask).not.toHaveBeenCalled()
    expect(mocks.startGrading).not.toHaveBeenCalled()
  })

  it('文件夹里没有受支持的作业: 抛错且不建任务', async () => {
    const dir = await makeFolder(['说明.txt', 'Thumbs.db'])
    await expect(runGradingAutopilot({ ...EXAM, homeworkPaths: [dir] })).rejects.toThrow(
      '文件夹里没有作业',
    )
    expect(mocks.createTask).not.toHaveBeenCalled()
  })

  it('dual 未配置第二模型时失败且不建任务', async () => {
    settingsState.grading = {}
    await expect(runGradingAutopilot({ ...EXAM, gradingStrategy: 'dual' })).rejects.toThrow(
      DUAL_MODEL_MISSING,
    )
    expect(mocks.createTask).not.toHaveBeenCalled()
  })

  it('路径有问题时不该让教师先点一次极致模式的费用确认', async () => {
    setTeacherConfirmSender(() => {
      throw new Error('路径还没校验就弹了费用确认')
    })
    await expect(
      runGradingAutopilot({ ...EXAM, gradingStrategy: 'extreme' }),
    ).rejects.toThrow('找不到')
    expect(mocks.createTask).not.toHaveBeenCalled()
  })
})

describe('runGradingAutopilot — 极致模式的费用确认永远保留', () => {
  it('没说「页面上已确认」: 照旧等教师确认; 取消则不建任务', async () => {
    const input = await examInput()
    setTeacherConfirmSender((req) => {
      expect(req.kind).toBe('extreme-grading')
      resolveTeacherConfirm(req.id, false)
    })
    await expect(runGradingAutopilot({ ...input, gradingStrategy: 'extreme' })).rejects.toThrow(
      '未创建或更改任务',
    )
    expect(mocks.createTask).not.toHaveBeenCalled()
  })

  it('没说「页面上已确认」且确认窗口不可用: 不建任务', async () => {
    const input = await examInput()
    await expect(
      runGradingAutopilot({ ...input, gradingStrategy: 'extreme' }),
    ).rejects.toThrow('教师确认窗口不可用')
    expect(mocks.createTask).not.toHaveBeenCalled()
  })

  it('页面链说「已经确认过」: 不再要教师确认框, 直接建任务开批', async () => {
    const input = await examInput()
    setTeacherConfirmSender(() => {
      throw new Error('页面上已经确认过, 不该再弹确认框')
    })
    const result = await runGradingAutopilot({
      ...input,
      gradingStrategy: 'extreme',
      extremeConfirmed: true,
    })
    expect(result.ok).toBe(true)
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ gradingStrategy: 'extreme' }),
    )
    expect(mocks.startGrading).toHaveBeenCalledTimes(1)
  })

  it('对话链(薄包装)没有「已确认」这个口子: 极致模式一律走教师确认框', async () => {
    const input = await examInput()
    setTeacherConfirmSender((req) => resolveTeacherConfirm(req.id, true))
    await startGradingFromFiles({ ...input, gradingStrategy: 'extreme' })
    expect(mocks.startGrading).toHaveBeenCalledTimes(1)
  })
})

describe('runGradingAutopilot — 任务类型与批改模式缺省', () => {
  it('考试卷: 缺省标准档; 原卷抽量规后导入、认人、就绪、开批', async () => {
    const input = await examInput()
    const result = await runGradingAutopilot(input)
    expect(result).toMatchObject({
      ok: true,
      taskId: 'grading-ap-1',
      kind: 'exam',
      gradingStrategy: 'standard',
      gradingStarted: true,
    })
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ name: '数学周测', kind: 'exam', gradingStrategy: 'standard' }),
    )
    expect(mocks.extract).toHaveBeenCalledWith(['C:/tmp/原卷.pdf'])
    expect(mocks.updateTask).toHaveBeenCalledWith('grading-ap-1', {
      rubric: [{ id: 'q-1', title: '一、计算', fullMark: 10, referenceAnswer: undefined, order: 1 }],
    })
    expect(mocks.importPapers).toHaveBeenCalledWith(
      'grading-ap-1',
      [{ files: [{ path: input.homeworkPaths[0] }] }],
    )
    expect(mocks.setStatus).toHaveBeenCalledWith('grading-ap-1', 'ready')
    expect(mocks.startGrading).toHaveBeenCalledWith('grading-ap-1', null, expect.any(Array), {
      autoPublish: true,
    })
  })

  it('日常作业: 不需要原卷、不抽量规; 缺省快改档; 作业要求随任务写入', async () => {
    const dir = await makeFolder(['a.jpg'])
    const result = await runGradingAutopilot({
      name: '练习册第 12 页',
      kind: 'homework',
      homeworkPaths: [dir],
      homeworkBrief: ' 第 12 页 1–5 题 ',
    })
    expect(result).toMatchObject({
      ok: true,
      kind: 'homework',
      gradingStrategy: 'fast',
      rubricQuestions: 0,
    })
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'homework',
        gradingStrategy: 'fast',
        homeworkBrief: '第 12 页 1–5 题',
      }),
    )
    expect(mocks.extract).not.toHaveBeenCalled()
    expect(mocks.updateTask).not.toHaveBeenCalled()
    expect(mocks.startGrading).toHaveBeenCalledTimes(1)
  })

  it('考试卷不收作业要求; 显式给的批改模式原样用', async () => {
    const exam = await examInput()
    await runGradingAutopilot({ ...exam, homeworkBrief: '不该写进去', gradingStrategy: 'dual' })
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ homeworkBrief: undefined, gradingStrategy: 'dual' }),
    )
    const dir = await makeFolder(['a.jpg'])
    await runGradingAutopilot({
      name: '练习册',
      kind: 'homework',
      homeworkPaths: [dir],
      gradingStrategy: 'standard',
    })
    expect(mocks.createTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ gradingStrategy: 'standard' }),
    )
  })

  it('日常作业给了原卷: 照旧从原卷抽量规', async () => {
    const dir = await makeFolder(['a.jpg'])
    await runGradingAutopilot({
      name: '练习册',
      kind: 'homework',
      homeworkPaths: [dir],
      samplePaths: ['C:/tmp/练习册答案.pdf'],
    })
    expect(mocks.extract).toHaveBeenCalledWith(['C:/tmp/练习册答案.pdf'])
    expect(mocks.updateTask).toHaveBeenCalledTimes(1)
  })
})

describe('runGradingAutopilot — 文件夹', () => {
  it('按文件名自然顺序展开(1、2、10), 不受支持的文件跳过, 不递归; 子目录不当作业(名字像照片也不行)', async () => {
    const dir = await makeFolder([
      '10.jpg',
      '2.PNG',
      '1.jpg',
      '说明.txt',
      'Thumbs.db',
      'scan.pdf',
      'pack.zip',
      'sub/nested.jpg',
    ])
    // 一个名叫「备份.jpg」的子目录: 只看扩展名会把它当成一份作业
    await fsp.mkdir(path.join(dir, '备份.jpg'))
    await runGradingAutopilot({ ...(await examInput()), homeworkPaths: [dir] })
    const batches = mocks.importPapers.mock.calls[0]?.[1] as Array<{
      files: Array<{ path: string }>
    }>
    const names = batches.map((b) => path.basename(b.files[0]?.path ?? ''))
    expect(names).toEqual(['1.jpg', '2.PNG', '10.jpg', 'pack.zip', 'scan.pdf'])
    // 一个文件一批(与对话链原来的「一个路径一批」同口径)
    expect(batches.every((b) => b.files.length === 1)).toBe(true)
  })

  it('手机原图 (HEIC) 与扫描件 (TIFF) 也当作业 (导入时转成 JPEG), 按文件名自然顺序排进去', async () => {
    const dir = await makeFolder(['1.jpg', 'IMG_0002.HEIC', 'IMG_0001.heic', '扫描件.tiff', '说明.txt'])
    await runGradingAutopilot({ ...(await examInput()), homeworkPaths: [dir] })
    const batches = mocks.importPapers.mock.calls[0]?.[1] as Array<{
      files: Array<{ path: string }>
    }>
    const names = batches.map((b) => path.basename(b.files[0]?.path ?? ''))
    // 汉字与字母谁先谁后随系统排序规则变, 只钉「都在」和两张照片之间的自然顺序
    expect([...names].sort()).toEqual(['1.jpg', 'IMG_0001.heic', 'IMG_0002.HEIC', '扫描件.tiff'].sort())
    expect(names.indexOf('IMG_0001.heic')).toBeLessThan(names.indexOf('IMG_0002.HEIC'))
  })

  it('文件与文件夹可以混着给; 同一个文件只导入一次', async () => {
    const dir = await makeFolder(['1.jpg', '2.jpg'])
    const explicit = path.join(dir, '2.jpg')
    await runGradingAutopilot({ ...(await examInput()), homeworkPaths: [explicit, dir] })
    const batches = mocks.importPapers.mock.calls[0]?.[1] as Array<{
      files: Array<{ path: string }>
    }>
    expect(batches.map((b) => path.basename(b.files[0]?.path ?? ''))).toEqual(['2.jpg', '1.jpg'])
  })
})

describe('runGradingAutopilot — 建好任务之后的失败不丢任务', () => {
  it('原卷认不出量规: 返回 ok:false、任务号、停在哪一步、原因; 不导入不开批', async () => {
    const input = await examInput()
    mocks.extract.mockRejectedValueOnce(new Error('样卷看不清,没认出题目'))
    const result = await runGradingAutopilot(input)
    expect(result).toMatchObject({
      ok: false,
      taskId: 'grading-ap-1',
      stage: 'rubric',
      error: '样卷看不清,没认出题目',
    })
    expect(result.ok === false && result.hint).toContain('批改作业')
    expect(mocks.createTask).toHaveBeenCalledTimes(1)
    expect(mocks.importPapers).not.toHaveBeenCalled()
    expect(mocks.startGrading).not.toHaveBeenCalled()
  })

  it('日常作业给了原卷但认不出量规: 不算失败, 不带量规继续(开批时 AI 拟定)', async () => {
    const dir = await makeFolder(['a.jpg'])
    mocks.extract.mockRejectedValueOnce(new Error('样卷看不清'))
    const result = await runGradingAutopilot({
      name: '练习册',
      kind: 'homework',
      homeworkPaths: [dir],
      samplePaths: ['C:/tmp/答案.pdf'],
    })
    expect(result.ok).toBe(true)
    expect(mocks.startGrading).toHaveBeenCalledTimes(1)
  })

  it('导入失败: 停在导入这一步, 不认人', async () => {
    const input = await examInput()
    mocks.importPapers.mockRejectedValueOnce(new Error('文件超过 25MB 上限: a.jpg'))
    const result = await runGradingAutopilot(input)
    expect(result).toMatchObject({
      ok: false,
      taskId: 'grading-ap-1',
      stage: 'import',
      error: '文件超过 25MB 上限: a.jpg',
    })
    expect(mocks.identify).not.toHaveBeenCalled()
  })

  it('认人失败: 作业已导入, 停在认人这一步, 不开批', async () => {
    const input = await examInput()
    mocks.execute.mockResolvedValue({
      success: true,
      data: { students: [{ name: '张三', class_id: '高一4班' }] },
    })
    mocks.identify.mockRejectedValueOnce(new Error('模型超时'))
    const result = await runGradingAutopilot(input)
    expect(result).toMatchObject({
      ok: false,
      taskId: 'grading-ap-1',
      stage: 'identify',
      error: '模型超时',
    })
    expect(mocks.importPapers).toHaveBeenCalledTimes(1)
    expect(mocks.startGrading).not.toHaveBeenCalled()
    // 提示里说的是导入之后的份数(真实窗口里走查时这里写过「已导入 0 份」)
    expect(result.ok === false && result.hint).toContain('作业已导入 1 份')
  })

  it('开批失败(比如批改模型没配好): 停在开批这一步, 任务留在就绪等教师处理', async () => {
    const input = await examInput()
    mocks.startGrading.mockRejectedValueOnce(new Error('批改模型不存在: p/m'))
    const result = await runGradingAutopilot(input)
    expect(result).toMatchObject({
      ok: false,
      taskId: 'grading-ap-1',
      stage: 'run',
      error: '批改模型不存在: p/m',
    })
    // 对话里的模型照着这句话引导教师: 任务已建、导入了 1 份
    expect(result.ok === false && result.hint).toContain('导入 1 份')
    expect(mocks.setStatus).toHaveBeenCalledWith('grading-ap-1', 'ready')
  })

  it('原卷一份题目都认不出: 同样停在认标准这一步, 不导入', async () => {
    const input = await examInput()
    mocks.extract.mockResolvedValueOnce([])
    const result = await runGradingAutopilot(input)
    expect(result).toMatchObject({
      ok: false,
      taskId: 'grading-ap-1',
      stage: 'rubric',
      error: '没能从原卷认出任何题目',
    })
    expect(mocks.importPapers).not.toHaveBeenCalled()
  })
})

describe('runGradingAutopilot — 不开批的情况与回执', () => {
  it('花名册为空: 不识别不开批, 提示先配名册', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: { students: [] } })
    mocks.getTask.mockResolvedValueOnce({ ...mocks.task, papers: [] })
    const result = await runGradingAutopilot(await examInput())
    expect(mocks.identify).not.toHaveBeenCalled()
    expect(mocks.startGrading).not.toHaveBeenCalled()
    expect(result.ok && result.gradingStarted).toBe(false)
    expect(result.ok && result.hint).toContain('花名册为空')
  })

  it('回执里带份数、认人结果与提示; 对话里的模型据此知道批完不一定自动发布', async () => {
    mocks.execute.mockResolvedValue({
      success: true,
      data: { students: [{ name: '张三', class_id: '高一4班' }] },
    })
    mocks.identify.mockResolvedValueOnce({ assigned: 1, unresolved: 2, merged: 3, duplicates: ['张三'] })
    const result = await runGradingAutopilot(await examInput())
    expect(result).toMatchObject({
      ok: true,
      papers: 1,
      assigned: 1,
      unresolved: 2,
      merged: 3,
      duplicates: ['张三'],
      gradingStarted: true,
      autoPublish: true,
    })
    expect(result.ok && result.hint).toContain('自动合并 3 页续页')
    expect(result.ok && result.hint).toContain('不自动发布')
  })

  it('autoPublish 与窗口原样交给开批(桌面通知点开时要把窗口叫到前面)', async () => {
    const input = await examInput()
    const win = { show: () => {} } as never
    await runGradingAutopilot(input, undefined, win)
    expect(mocks.startGrading).toHaveBeenCalledWith('grading-ap-1', win, expect.any(Array), {
      autoPublish: true,
    })
    await runGradingAutopilot({ ...input, autoPublish: false })
    expect(mocks.startGrading).toHaveBeenLastCalledWith('grading-ap-1', null, expect.any(Array), {
      autoPublish: false,
    })
  })
})

describe('startGradingFromFiles — 对话链的薄包装', () => {
  it('成功时回执字段不变', async () => {
    const result = await startGradingFromFiles(await examInput())
    expect(result).toMatchObject({
      taskId: 'grading-ap-1',
      name: '一键全包',
      rubricQuestions: 1,
      papers: 1,
      gradingStarted: true,
      autoPublish: true,
      gradingStrategy: 'standard',
    })
    expect(mocks.startGrading).toHaveBeenCalledTimes(1)
  })

  it('建好任务之后失败: 转成抛错, 消息里带任务号与原因(对话里的模型拿得到任务号)', async () => {
    const input = await examInput()
    mocks.startGrading.mockRejectedValue(new Error('批改模型不存在: p/m'))
    await expect(startGradingFromFiles(input)).rejects.toThrow('批改模型不存在')
    await expect(startGradingFromFiles(input)).rejects.toThrow('grading-ap-1')
    expect(mocks.createTask).toHaveBeenCalledTimes(2)
  })
})

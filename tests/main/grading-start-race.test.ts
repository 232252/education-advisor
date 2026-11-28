// =============================================================
// batch 174 — startGrading 的"已在批改中"闸门存在 TOCTOU 竞态
//
// 缺陷:startGrading 先 `if (activeRuns.has(taskId)) throw`,但 activeRuns 要到
// `await getTask` / `await setStatus` **之后**才写入。两次并发调用(双击"开始批改"、
// 渲染层重试 + 自动触发同时到达)都能通过检查,于是同一任务跑起两条管线:
//   - 每份试卷被 AI 批改两次(费用翻倍,进度条乱跳);
//   - 两条管线交替 saveAiResult/终态 setStatus,后写覆盖前写;
//   - autoPublish 时可能重复建考试/重复发布。
//
// 契约:检查与占位必须是同步的原子区(先 set 再 await),校验失败要把占位退回;
// 异步作业结束时只清自己那份占位(不得误删后续运行的 controller)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: (name: string) => (name === 'userData' ? `${tmpBase}/grading-race-test` : `/tmp/${name}`),
    gs: {
      getTask: vi.fn(),
      setStatus: vi.fn(async () => {}),
      saveAiResult: vi.fn(async () => {}),
      savePaperError: vi.fn(async () => {}),
      resetPaperForRegrade: vi.fn(async () => {}),
      applyPaperSnapshot: vi.fn(async () => {}),
      paperFilePath: vi.fn(() => '/tmp/x.jpg'),
    },
  }
})

vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ grading: {}, models: { agentRuntime: 'pi' } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => 'test-key' },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: () => ({ id: 'm', provider: 'x', name: 'mock', input: ['image'], maxTokens: 4096 }),
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  // 失败快速返回:本文件只测并发闸门,不测批改内容
  completeGradingCall: vi.fn(async () => {
    throw new Error('mock: skip grading content')
  }),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({ gradingService: mocks.gs }))

vi.mock('../../src/main/ipc/academic/cache', () => ({
  invalidateOnExamsWrite: vi.fn(),
  invalidateOnGradesWrite: vi.fn(),
}))

const { startGrading, isGradingActive, abortGrading } = await import(
  '../../src/main/services/grading/grading-pipeline'
)

const TASK = {
  id: 'task-1',
  status: 'ready',
  rubric: [{ id: 'q1', title: '题', fullMark: 10 }],
  papers: [
    { id: 'p1', studentName: '张三', status: 'pending', files: [] },
    { id: 'p2', studentName: '李四', status: 'pending', files: [] },
  ],
} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.gs.getTask.mockResolvedValue(structuredClone(TASK))
  abortGrading('task-1')
})

/** 让异步"批改作业"跑到第一条 await 之后停住,便于观察并发状态 */
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('startGrading — 并发闸门', () => {
  it('两次并发 start:第二次必须被拒,且只产生一条管线', async () => {
    const gate = deferred<unknown>()
    mocks.gs.getTask.mockImplementation(async () => {
      // 第一次 getTask 挂起,模拟"检查通过但还没占位"的窗口
      if (!aborted) await gate.promise
      return structuredClone(TASK)
    })
    let aborted = false

    const first = startGrading('task-1', null)
    // 第一次已进入 await(getTask),此时尚未占位 → 旧实现会让第二次通过
    const second = startGrading('task-1', null)

    // 不 await second 本体:两边都被 gate 挂起时 await 会死锁。
    // 用 race 观察它"很快被拒"还是"一直挂着(说明真的并发跑起来了)"。
    const outcome = await Promise.race([
      second.then(
        () => 'resolved',
        (e: unknown) => `rejected:${e instanceof Error ? e.message : String(e)}`,
      ),
      new Promise<string>((r) => setTimeout(() => r('pending'), 200)),
    ])
    expect(outcome).toBe('rejected:该任务已在批改中')

    aborted = true
    gate.resolve(undefined)
    await first

    expect(mocks.gs.setStatus).toHaveBeenCalledTimes(1)
  })

  it('校验失败(量规为空)要退回占位:修正后可以再次开始', async () => {
    const bad = { ...structuredClone(TASK), rubric: [] } as never
    mocks.gs.getTask.mockResolvedValueOnce(bad)
    await expect(startGrading('task-1', null)).rejects.toThrow('量规为空')
    // 占位必须已释放,否则教师修好量规后永远"已在批改中"
    expect(isGradingActive('task-1')).toBe(false)

    mocks.gs.getTask.mockResolvedValue(structuredClone(TASK))
    await startGrading('task-1', null)
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'grading')
  })
})

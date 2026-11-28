// =============================================================
// batch 175 — regradePapers 的并发闸门与"重置后 setStatus 失败"双缺陷
//
// 缺陷 A(竞态):与 startGrading 同型 —— 检查 activeRuns 后要 await getTask、
// 逐份 snapshot/reset、await setStatus 才 set,双击"重改"或"重改与批量批改
// 同时到达"会跑起两条作业:每卷 AI 批两遍、进度乱跳;更糟的是第二份快照可能
// 拍到第一份已重置后的空 ai,回滚时把旧分与教师复核抹掉。
//
// 缺陷 B(数据丢失):batch64 只回滚了 reset 循环内部的失败。若 reset 全部成功、
// 随后 setStatus('grading') 抛错,旧分数与复核已被清空且不恢复 —— 教师重改
// 一次什么都没得到,还丢了原来的分。
//
// 契约:检查+占位同步原子;重置旧结果→setStatus 整段失败必须回滚已重置的卷;
// 占位在失败路径释放(修好后可重试)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    getPath: (name: string) =>
      name === 'userData' ? `${tmpBase}/grading-regrade-race-test` : `/tmp/${name}`,
    gs: {
      getTask: vi.fn(),
      setStatus: vi.fn(async () => {}),
      resetPaperForRegrade: vi.fn(async () => {}),
      applyPaperSnapshot: vi.fn(async () => {}),
      saveAiResult: vi.fn(async () => {}),
      savePaperError: vi.fn(async () => {}),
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

const { regradePapers, isGradingActive, abortGrading } = await import(
  '../../src/main/services/grading/grading-pipeline'
)

const TASK = {
  id: 'task-1',
  status: 'review',
  rubric: [{ id: 'q1', title: '题', fullMark: 10 }],
  papers: [
    { id: 'p1', studentName: '张三', status: 'graded', ai: { totalScore: 8 }, files: [] },
    { id: 'p2', studentName: '李四', status: 'graded', ai: { totalScore: 9 }, files: [] },
  ],
} as never

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  abortGrading('task-1')
  mocks.gs.getTask.mockImplementation(async () => structuredClone(TASK))
  mocks.gs.setStatus.mockResolvedValue(undefined)
  mocks.gs.resetPaperForRegrade.mockResolvedValue(undefined)
})

describe('regradePapers — 并发闸门', () => {
  it('两次并发 regrade:第二次必须被拒,且只产生一条作业', async () => {
    const gate = deferred<unknown>()
    let firstCall = true
    mocks.gs.getTask.mockImplementation(async () => {
      if (firstCall) {
        firstCall = false
        await gate.promise
      }
      return structuredClone(TASK)
    })

    const first = regradePapers('task-1', ['p1'], null)
    const second = regradePapers('task-1', ['p2'], null)

    const outcome = await Promise.race([
      second.then(
        () => 'resolved',
        (e: unknown) => `rejected:${e instanceof Error ? e.message : String(e)}`,
      ),
      new Promise<string>((r) => setTimeout(() => r('pending'), 200)),
    ])
    expect(outcome).toBe('rejected:该任务已在批改中')

    gate.resolve(undefined)
    await first
    // 只有第一份进入重置(setStatus 也只被调一次 = 一条作业)
    expect(mocks.gs.setStatus).toHaveBeenCalledTimes(1)
    expect(mocks.gs.resetPaperForRegrade).toHaveBeenCalledTimes(1)
  })
})

describe('regradePapers — 重置后失败必须回滚旧结果', () => {
  it('setStatus 抛错:两份卷都回滚,且占位释放可重试', async () => {
    mocks.gs.setStatus.mockRejectedValueOnce(new Error('db locked'))

    await expect(regradePapers('task-1', ['p1', 'p2'], null)).rejects.toThrow('db locked')

    // 两卷都被重置过,也都必须回滚
    expect(mocks.gs.resetPaperForRegrade).toHaveBeenCalledTimes(2)
    expect(mocks.gs.applyPaperSnapshot).toHaveBeenCalledTimes(2)
    // 回滚内容必须是重置前的旧结果(不是空 ai)
    const restored = mocks.gs.applyPaperSnapshot.mock.calls.map(
      (c: unknown[]) => (c as [string, string, { ai?: { totalScore?: number } }])[2],
    )
    expect(restored.map((s) => s.ai?.totalScore).sort()).toEqual([8, 9])
    expect(isGradingActive('task-1')).toBe(false)
  })

  it('试卷不存在(快照阶段抛错):不进入重置,占位释放', async () => {
    await expect(regradePapers('task-1', ['p-missing'], null)).rejects.toThrow('试卷不存在')
    expect(mocks.gs.resetPaperForRegrade).not.toHaveBeenCalled()
    expect(isGradingActive('task-1')).toBe(false)
  })
})

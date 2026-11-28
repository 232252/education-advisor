// =============================================================
// batch 64 — regrade 重置循环中途失败不回滚已重置卷(数据丢失)
// 逐份 resetPaperForRegrade 清空 ai/review 并落盘;第二份抛错(写盘
// 失败/并发进 grading)直接上抛,第一份旧分与教师复核已永久清空。
// snapshots 已建但此路径未用。契约: 重置中途失败 → 已重置卷全部
// 回滚快照,错误上抛,不进作业。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  // vi.hoisted 早于 import 执行:目录等 getPath 真被调用时再取(那时助手已加载);同一路径只算一次
  let userData = ''
  const userDataDir = () => (userData ||= `${fileTmpDir()}/regrade-rollback-test`)
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return userDataDir()
      throw new Error(`Unexpected path: ${name}`)
    }),
    getSettings: vi.fn(() => ({
      grading: { provider: 'prov-a', model: 'model-a' },
      models: { agentRuntime: 'pi' },
    })),
    resolveModel: vi.fn(() => ({
      provider: 'prov-a',
      id: 'model-a',
      input: ['image'],
      maxTokens: 8192,
    })),
    gs: {
      getTask: vi.fn(),
      resetPaperForRegrade: vi.fn(),
      setStatus: vi.fn(),
      saveAiResult: vi.fn(),
      applyPaperSnapshot: vi.fn(),
      paperFilePath: vi.fn((_t: string, s: string) => `${tmpBase}/${s}`),
    },
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: vi.fn(),
  getEnvApiKey: () => undefined,
}))
vi.mock('@earendil-works/pi-ai', () => ({
  parseJsonWithRepair: (s: string) => JSON.parse(s),
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: mocks.resolveModel,
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: vi.fn(),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => 'test-key' },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: mocks.gs,
}))

import { regradePapers } from '../../src/main/services/grading/grading-pipeline'

const mkTask = () => ({
  id: 't-1',
  name: '重改回滚',
  semester: '2026 上',
  status: 'review' as const,
  gradingStrategy: 'fast' as const,
  rubric: [{ id: 'q-1', title: '选择题', fullMark: 30, order: 1, referenceAnswer: '1-5 BACDA' }],
  papers: [
    {
      id: 'p-1',
      studentName: '张三',
      files: [{ name: 'p1.jpg', storedName: 'p1.jpg', mime: 'image/jpeg', bytes: 12 }],
      uploadedAt: '2026-01-01T00:00:00Z',
      status: 'graded' as const,
      ai: { questions: [{ questionId: 'q-1', score: 25 }], totalScore: 25 },
      review: { overallComment: '教师复核意见', questions: {} },
    },
    {
      id: 'p-2',
      studentName: '李四',
      files: [{ name: 'p2.jpg', storedName: 'p2.jpg', mime: 'image/jpeg', bytes: 12 }],
      uploadedAt: '2026-01-01T00:00:00Z',
      status: 'graded' as const,
      ai: { questions: [{ questionId: 'q-1', score: 20 }], totalScore: 20 },
    },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
})

beforeEach(() => {
  mocks.gs.getTask.mockReset().mockImplementation(async () => mkTask())
  mocks.gs.resetPaperForRegrade.mockReset()
  mocks.gs.setStatus.mockReset().mockResolvedValue(undefined)
  mocks.gs.applyPaperSnapshot.mockReset().mockResolvedValue(undefined)
})

describe('regradePapers — 重置中途失败回滚', () => {
  it('第二份重置抛错: 第一份已重置卷回滚快照(旧分与复核不丢)', async () => {
    mocks.gs.resetPaperForRegrade
      .mockResolvedValueOnce(undefined) // p-1 重置成功(旧分已清)
      .mockRejectedValueOnce(new Error('写盘失败')) // p-2 重置失败
    await expect(regradePapers('t-1', ['p-1', 'p-2'], null)).rejects.toThrow('写盘失败')
    // p-1 必须回滚(缺陷形态: 直接上抛,p-1 旧分永久丢失)
    expect(mocks.gs.applyPaperSnapshot).toHaveBeenCalledWith(
      't-1',
      'p-1',
      expect.objectContaining({
        ai: expect.objectContaining({ totalScore: 25 }),
        review: expect.objectContaining({ overallComment: '教师复核意见' }),
      }),
    )
    // 不进作业
    expect(mocks.gs.setStatus).not.toHaveBeenCalledWith('t-1', 'grading')
  })

  it('全部重置成功则不回滚(正常路径不回归)', async () => {
    mocks.gs.resetPaperForRegrade.mockResolvedValue(undefined)
    // 重置成功后进作业;异步批改体让其自然跑(模型 mock 返回空 → 标 failed 回滚属正常)
    await regradePapers('t-1', ['p-1'], null)
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('t-1', 'grading')
  })
})
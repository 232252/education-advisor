// =============================================================
// batch 176 — grading/run-guard:批改/重改/识别归属三种作业的全局互斥
//
// 背景:batch174/175 修掉了 startGrading / regradePapers 各自的 TOCTOU,但
// 「识别归属」仍是裸奔,且三种作业之间没有互斥:
//   - 双击"识别归属" → 两份识别并行,同一卷识别两次、assignPaper 互相覆盖;
//   - 识别进行中点"开始批改"(或反之)→ 一个在改卷面身份、一个按身份批改,
//     批改用的是识别前的快照,批完又把识别结果当 pending 重批(同一卷两次钱);
//   - 重改与识别同时进行 → 快照/重置交错。
//
// 契约:
//   1) 同一任务同一时刻只有一种作业在跑(识别与批改作业内部调用例外);
//   2) 冲突文案按在跑作业给:批改/重改 → "已在批改中",识别 → "正在识别归属";
//   3) 释放带所有权判断:别的作业不能误清当前占位;
//   4) 识别两次并发:第二次被拒,第一次结束后可再次识别(占位已释放)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  return {
    filesDir: `${tmpBase}/identify-guard-${Date.now()}`,
    state: { task: null as unknown as Record<string, unknown> | null },
    responses: [] as Array<{ name: string; number: string }>,
    completeSimple: vi.fn(),
    paperFilePath: vi.fn((_id: string, storedName: string) => `${tmpBase}/identify-guard/${storedName}`),
    savePaperIdentity: vi.fn(async () => {}),
    assignPaper: vi.fn(async () => {}),
    appendPaperPages: vi.fn(async () => {}),
    getTask: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TEMP || '/tmp'}/identify-guard-user` },
}))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: mocks.completeSimple,
  getEnvApiKey: () => undefined,
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeSimple(...args),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/profile-service', () => ({
  profileService: {
    get: async () => ({}),
    list: async () => [],
  },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ grading: {}, models: {} }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => 'test-key' },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: () => ({ id: 'm', provider: 'x', name: 'mock', input: ['image'], maxTokens: 4096 }),
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: {
    getTask: mocks.getTask,
    paperFilePath: mocks.paperFilePath,
    savePaperIdentity: mocks.savePaperIdentity,
    assignPaper: mocks.assignPaper,
    appendPaperPages: mocks.appendPaperPages,
  },
}))
// 图片解码只需返回占位(识别链路把图片转 base64,内容无关)
vi.mock('../../src/main/services/grading/paper-images', () => ({
  buildPaperImages: async () => [{ data: '', mimeType: 'image/jpeg' }],
}))

import {
  acquireTaskRun,
  activeTaskRunKind,
  releaseTaskRun,
  resetTaskRunsForTests,
} from '../../src/main/services/grading/run-guard'
import { identifyUnassignedPapers } from '../../src/main/services/grading/identify-papers'

const TASK = {
  id: 'task-1',
  status: 'review',
  rubric: [{ id: 'q1', title: '题', fullMark: 10 }],
  papers: [
    {
      id: 'p1',
      studentName: null,
      status: 'unassigned',
      files: [{ name: 'b1-scan-p1.jpg', storedName: 's1.jpg', mime: 'image/jpeg', bytes: 10 }],
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  resetTaskRunsForTests()
  mocks.getTask.mockImplementation(async () => structuredClone(TASK))
  mocks.completeSimple.mockResolvedValue({
    stopReason: 'stop',
    content: [{ type: 'text', text: JSON.stringify({ name: '张三', number: '01' }) }],
  })
})

describe('run-guard — 互斥与所有权', () => {
  it('批改在跑时:识别/再次批改都被拒,文案区分作业类型', () => {
    acquireTaskRun('task-1', 'grading')
    expect(() => acquireTaskRun('task-1', 'identify')).toThrow('该任务已在批改中')
    expect(() => acquireTaskRun('task-1', 'grading')).toThrow('该任务已在批改中')
    releaseTaskRun('task-1', 'grading')
    expect(activeTaskRunKind('task-1')).toBeUndefined()
  })

  it('识别在跑时:批改被拒且文案说明正在识别', () => {
    acquireTaskRun('task-1', 'identify')
    expect(() => acquireTaskRun('task-1', 'grading')).toThrow('正在识别归属')
    releaseTaskRun('task-1', 'identify')
  })

  it('allowKinds 白名单让批改作业内部的识别放行', () => {
    acquireTaskRun('task-1', 'grading')
    expect(() =>
      acquireTaskRun('task-1', 'identify', ['grading', 'regrade']),
    ).not.toThrow()
    releaseTaskRun('task-1', 'identify')
  })

  it('释放带所有权:别的作业不能误清当前占位', () => {
    acquireTaskRun('task-1', 'identify')
    releaseTaskRun('task-1', 'grading')
    expect(activeTaskRunKind('task-1')).toBe('identify')
    releaseTaskRun('task-1', 'identify')
    expect(activeTaskRunKind('task-1')).toBeUndefined()
  })
})

describe('identifyUnassignedPapers — 在途互斥', () => {
  it('并发两次识别:第二次被拒;第一次结束后可再次识别(占位已释放)', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    mocks.completeSimple.mockImplementation(async () => {
      await gate
      return {
        stopReason: 'stop',
        content: [{ type: 'text', text: JSON.stringify({ name: '张三', number: '01' }) }],
      }
    })

    const first = identifyUnassignedPapers('task-1', [{ name: '张三' }])
    // 第二次必须在同步入口就被拦(不等 AI)
    await expect(identifyUnassignedPapers('task-1', [{ name: '张三' }])).rejects.toThrow(
      '正在识别归属',
    )
    release()
    await first
    // 占位已释放:再跑一次可以进入(不再抛冲突)
    await expect(identifyUnassignedPapers('task-1', [{ name: '张三' }])).resolves.toBeDefined()
  })

  it('未放行时批改态任务拒绝识别(沿用原有状态闸)', async () => {
    mocks.getTask.mockImplementation(async () =>
      structuredClone({ ...TASK, status: 'grading' }),
    )
    await expect(identifyUnassignedPapers('task-1', [{ name: '张三' }])).rejects.toThrow(
      '不可识别归属',
    )
  })
})

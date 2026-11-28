// =============================================================
// batch 28 — 母版模板复用须校验 box.page 在卷页数内
// templateUsable 原只查 x/w 有限+覆盖全题,不查 page:2 页模板若
// 模型输出 page:5,全班该题裁错页(裁到不存在的页)。契约: 任一
// box.page ≥ 卷页数 → 模板不可用,回落逐卷 locate。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { GradingPaper, GradingTask, RubricQuestion } from '@shared/types'
import type { Api, Model } from '@earendil-works/pi-ai/compat'

const mocks = vi.hoisted(() => {
  // vi.hoisted 早于 import 执行:目录等 getPath 真被调用时再取(那时助手已加载);同一路径只算一次
  let userData = ''
  const userDataDir = () => (userData ||= `${fileTmpDir()}/template-page-check-test`)
  return {
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return userDataDir()
      throw new Error(`Unexpected path: ${name}`)
    }),
    completeSimple: vi.fn(),
    paperFilePath: vi.fn(),
  }
})
vi.mock('electron', () => ({ app: { getPath: mocks.getPath } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: mocks.completeSimple,
  getEnvApiKey: () => undefined,
}))
vi.mock('@earendil-works/pi-ai', () => ({ parseJsonWithRepair: (s: string) => JSON.parse(s) }))
vi.mock('@napi-rs/canvas', () => ({
  loadImage: async () => {
    throw new Error('skip crop in test')
  },
  createCanvas: () => {
    throw new Error('skip crop in test')
  },
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeSimple(...args),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ models: { agentRuntime: 'pi' } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => undefined },
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: { paperFilePath: mocks.paperFilePath },
}))

import { gradePaperStaged } from '../../src/main/services/grading/staged-pipeline'

function q(partial: Partial<RubricQuestion> & { id: string; title: string }): RubricQuestion {
  return { fullMark: 10, order: 1, ...partial }
}
const RUBRIC = [
  q({ id: 'q-1', title: '一、单选题（每小题2分，共2小题）', fullMark: 4, referenceAnswer: 'BA' }),
  q({ id: 'q-2', title: '三、计算题', fullMark: 10 }),
]
const fakeModel = { provider: 'p', id: 'm', input: ['image'], maxTokens: 8192 } as unknown as Model<Api>
const textResult = (text: string) => ({
  stopReason: 'stop' as const,
  content: [{ type: 'text' as const, text }],
  usage: { input: 10, output: 10 },
})
function defaultDispatch(
  _model: unknown,
  req: { systemPrompt?: string },
): ReturnType<typeof textResult> {
  const sys = req.systemPrompt ?? ''
  if (sys.includes('版面定位')) {
    return textResult(
      '{"boxes":[{"questionId":"q-1","page":0,"x":0.05,"y":0.05,"w":0.9,"h":0.2},{"questionId":"q-2","page":0,"x":0.05,"y":0.4,"w":0.9,"h":0.5}]}',
    )
  }
  if (sys.includes('只认读')) return textResult('{"answers":[{"no":1,"value":"B"},{"no":2,"value":"A"}]}')
  return textResult('{"score":7,"evidence":"依据：过程基本正确"}')
}
const sysPromptOf = (req: unknown) => (req as { systemPrompt?: string }).systemPrompt ?? ''

const paperFile = (storedName: string) => ({ name: storedName, storedName, mime: 'image/jpeg', bytes: 16 })

describe('gradePaperStaged — 模板 box.page 越界回落 locate', () => {
  const tmpDir = `${fileTmpDir()}/tpl-page-${Date.now()}-${Math.random().toString(36).slice(2)}`
  beforeAll(async () => {
    await fsp.mkdir(tmpDir, { recursive: true })
    await fsp.writeFile(join(tmpDir, 'p1.jpg'), Buffer.from('fake-jpeg'))
    mocks.paperFilePath.mockImplementation((_t: string, s: string) => join(tmpDir, s))
  })

  it('2 页卷模板含 page:5 的 box → 不复用模板,发 locate', async () => {
    mocks.completeSimple.mockReset()
    mocks.completeSimple.mockImplementation(defaultDispatch)
    const task = {
      id: 'task-1',
      name: '测试',
      semester: '2026 上',
      status: 'review',
      rubric: RUBRIC,
      papers: [
        {
          id: 'p-1',
          studentName: '张三',
          files: [paperFile('p1.jpg'), paperFile('p1.jpg')],
          uploadedAt: '2026-01-01T00:00:00Z',
          status: 'pending',
        } satisfies GradingPaper,
      ],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      overlayTemplate: {
        files: [paperFile('tpl-0.jpg'), paperFile('tpl-1.jpg')],
        boxes: {
          'q-1': { page: 0, x: 0.1, y: 0.1, w: 0.5, h: 0.2 },
          'q-2': { page: 5, x: 0.1, y: 0.5, w: 0.5, h: 0.3 }, // 越界页
        },
        calibratedAt: '2026-01-01T00:00:00Z',
      },
    } as GradingTask

    await gradePaperStaged({
      task,
      paperId: 'p-1',
      model: fakeModel,
      apiKey: 'k',
      signal: new AbortController().signal,
      selfVerify: false,
    })

    const locateCalls = mocks.completeSimple.mock.calls.filter(([, req]) =>
      sysPromptOf(req).includes('版面定位'),
    )
    expect(locateCalls).toHaveLength(1) // 模板不可用 → 逐卷 locate
  })
})
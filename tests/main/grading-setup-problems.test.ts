// =============================================================
// startGrading 开批前的模型体检: 问题一次报全
//
// 缺陷形态: resolveGradingExecution 遇到第一个问题就抛。教师用双评档时
// 主模型没填 Key、第二模型也没配 —— 点「开始 AI 批改」先报缺 Key,去填完
// 回来再点一次才报没配第二模型;配置问题越多来回越多。
// 契约: 所选档位会用到的每一项都检查完,问题用「；」连成一条报出来;
// 只有一个问题时文案与以前逐字相同;校验失败仍要退回运行槽(修好能再开始)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = await vi.hoisted(async () => {
  const { fileTmpDir } = await import('./helpers/temp-dir')
  let userData = ''
  return {
    getPath: (name: string) => {
      if (name === 'userData') return (userData ||= `${fileTmpDir()}/grading-setup-test`)
      throw new Error(`Unexpected path: ${name}`)
    },
    settings: { grading: {} as Record<string, string> },
    resolveModel: vi.fn(),
    getApiKey: vi.fn(),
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
vi.mock('@earendil-works/pi-ai/compat', () => ({
  completeSimple: vi.fn(),
  getEnvApiKey: () => undefined,
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => mocks.settings },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: (providerId: string) => mocks.getApiKey(providerId) },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: (...args: unknown[]) => mocks.resolveModel(...args),
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  // 失败快速返回:本文件只测开批前的校验,不测批改内容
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

const { startGrading, isGradingActive } = await import(
  '../../src/main/services/grading/grading-pipeline'
)

const PRIMARY = { id: 'model-a', provider: 'prov-a', name: '主', input: ['text', 'image'], maxTokens: 4096 }
const SECOND = { ...PRIMARY, id: 'model-b', provider: 'prov-b', name: '副' }

const TASK = {
  id: 'task-1',
  status: 'ready',
  gradingStrategy: 'dual',
  rubric: [{ id: 'q1', title: '题', fullMark: 10 }],
  papers: [{ id: 'p1', studentName: '张三', status: 'pending', files: [] }],
} as never

/** 摆出不同的配置: 主模型有没有 Key,第二模型配没配、有没有 Key。传 null 表示「没有」(缺省是都有) */
function configure(opts: { key?: string | null; second?: boolean; key2?: string | null } = {}) {
  // 不能拿 undefined 表示「没有」: 解构默认值恰好在 undefined 时生效,会悄悄变回有 Key
  const key = opts.key === undefined ? 'test-key' : (opts.key ?? undefined)
  const key2 = opts.key2 === undefined ? 'test-key-2' : (opts.key2 ?? undefined)
  const second = opts.second ?? false
  mocks.settings = {
    grading: {
      provider: 'prov-a',
      model: 'model-a',
      ...(second ? { provider2: 'prov-b', model2: 'model-b' } : {}),
    },
  }
  mocks.resolveModel.mockImplementation((providerId: string, modelId: string) => {
    if (providerId === 'prov-a' && modelId === 'model-a') return PRIMARY
    if (second && providerId === 'prov-b' && modelId === 'model-b') return SECOND
    return undefined
  })
  mocks.getApiKey.mockImplementation((providerId: string) =>
    providerId === 'prov-a' ? key : providerId === 'prov-b' ? key2 : undefined,
  )
}

const messageOf = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  throw new Error('应当被拒绝')
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.gs.getTask.mockResolvedValue(structuredClone(TASK))
})

describe('startGrading — 开批前的模型体检', () => {
  it('双评 + 主模型没 Key + 没配第二模型: 一条报错里两处都说到', async () => {
    configure({ key: null, second: false })
    const message = await messageOf(startGrading('task-1', null))

    expect(message.split('；')).toEqual([
      'Provider prov-a 未配置 API Key',
      '双评模式未配置第二模型(「模型」页的「批改作业模型」)',
    ])
    // 校验失败要退回运行槽
    expect(isGradingActive('task-1')).toBe(false)
    expect(mocks.gs.setStatus).not.toHaveBeenCalled()
  })

  it('只有一个问题时文案与以前逐字相同', async () => {
    configure({ key: null, second: true })
    expect(await messageOf(startGrading('task-1', null))).toBe('Provider prov-a 未配置 API Key')
  })

  it('第二模型的问题(缺 Key)与主模型的一起报', async () => {
    configure({ key: null, second: true, key2: null })
    const message = await messageOf(startGrading('task-1', null))
    expect(message.split('；')).toEqual([
      'Provider prov-a 未配置 API Key',
      '双评第二模型 Provider prov-b 未配置 API Key',
    ])
  })

  it('只有第二模型缺 Key 时也拒绝开批,文案只说第二模型', async () => {
    configure({ second: true, key2: null })
    expect(await messageOf(startGrading('task-1', null))).toBe(
      '双评第二模型 Provider prov-b 未配置 API Key',
    )
    expect(isGradingActive('task-1')).toBe(false)
  })

  it('问题修完后不用重启任务,直接能开始', async () => {
    configure({ key: null, second: false })
    await messageOf(startGrading('task-1', null))

    configure({ second: true })
    await startGrading('task-1', null)
    expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'grading')
    // 让后台作业跑完,不把状态漏给下一个用例
    await vi.waitFor(() => expect(mocks.gs.setStatus).toHaveBeenCalledWith('task-1', 'review'))
  })
})

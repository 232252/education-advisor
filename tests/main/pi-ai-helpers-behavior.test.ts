// =============================================================
// batch 272 — pi-ai-helpers(纯函数)的行为测试:错误分类、探测选模、事件映射
//
// 此前只有探测选模与分类的正例(28 / 61 个分支)。补决策表时照出两处宽匹配:
//   ① isRetryableError 用 includes('429' / '500' / '502' / '503' / '504') —— token 数、请求号、
//      时间里的同样数字(max_tokens 1500 / …042912… / 15:00)都会被判成「可重试」;
//   ② isModelPlanDeniedError 用 includes('1311') —— 请求号、时间(13:11)、token 数(13112)
//      都会被判成「套餐未开放」,连接测试于是白换一个模型再试。
// 契约:状态码 / 错误码要前后都不是数字或字母才算数。
// =============================================================

import { describe, expect, it } from 'vitest'

import {
  backoffDelayMs,
  costScore,
  createAssistantPlaceholder,
  dedupeModels,
  extractPartialToolCall,
  isAuthRejectedError,
  isModelPlanDeniedError,
  isRetryableError,
  mapEvent,
  rankProbeModels,
  selectCheapestModel,
  selectProbeModel,
  zeroedUsage,
} from '../../src/main/services/pi-ai-helpers'

function model(id: string, input?: number, output = input) {
  return {
    id,
    name: id,
    cost: { input, output, cacheRead: 0, cacheWrite: 0 },
  } as never
}

describe('错误分类 — 是不是密钥无效', () => {
  it.each([
    'HTTP 401',
    'status code: 401',
    'Invalid API key',
    'Incorrect API key provided',
    'invalid_api_key',
    'Unauthorized',
    'Authentication failed',
  ])('%s → 密钥无效', (message) => {
    expect(isAuthRejectedError(message)).toBe(true)
  })

  it.each(['Error 1401: internal', 'request_id: 8a401abc', 'Insufficient quota', 'model not found'])(
    '%s → 不是密钥问题',
    (message) => {
      expect(isAuthRejectedError(message)).toBe(false)
    },
  )
})

describe('错误分类 — 是不是套餐未开放', () => {
  it.each([
    '错误码 1311: 该模型当前套餐暂未开放',
    'status: 1311',
    '该模型暂未开放',
    '当前套餐没有权限调用该模型',
    'Your account does not have access to this model',
    'This model is not available on your plan',
  ])('%s → 套餐未开放', (message) => {
    expect(isModelPlanDeniedError(message)).toBe(true)
  })

  it.each(['Request id: 1311abc', 'failed at 13:11:02', 'usage: 13112 tokens', 'rate limit exceeded'])(
    '%s → 不是套餐未开放(只是数字里带 1311)',
    (message) => {
      expect(isModelPlanDeniedError(message)).toBe(false)
    },
  )
})

describe('错误分类 — 该不该重试', () => {
  it.each([
    '429 Too Many Requests',
    'HTTP 500 Internal Server Error',
    'status:502',
    '503 Service Unavailable',
    '(504) Gateway Timeout',
    'Request timeout',
    'network error',
    'ECONNRESET',
    'ECONNREFUSED',
    'Request was aborted',
    'Request timed out.',
  ])('%s → 可重试', (message) => {
    expect(isRetryableError(message)).toBe(true)
  })

  it.each([
    'max_tokens 1500 is too large',
    'Request id: 20250429120000',
    'rejected at 15:00:02',
    'context window is 8192 tokens; got 10500',
    '401 Unauthorized',
    'Invalid API key',
    'model not found',
  ])('%s → 不重试(确定性失败,或只是数字里带状态码)', (message) => {
    expect(isRetryableError(message)).toBe(false)
  })
})

describe('连接探测选哪个模型', () => {
  it('跳过套餐专属(Highspeed),按成本升序;缺价的排最后', () => {
    const ranked = rankProbeModels([
      model('glm-4-highspeed-flash', 0),
      model('dear', 5),
      model('unpriced'),
      model('cheap', 0.5),
    ])
    expect(ranked.map((m) => m.id)).toEqual(['cheap', 'dear', 'unpriced'])
    expect(selectProbeModel([model('glm-4-highspeed-flash', 0), model('cheap', 1)]).id).toBe('cheap')
  })

  it('全是套餐专属时回退到全量列表', () => {
    const ranked = rankProbeModels([model('a-highspeed', 0), model('b-high-speed', 0)])
    expect(ranked.map((m) => m.id)).toEqual(['a-highspeed', 'b-high-speed'])
  })

  it('空列表抛错', () => {
    expect(() => selectProbeModel([])).toThrow(/empty model list/)
    expect(() => selectCheapestModel([])).toThrow(/empty model list/)
  })

  it('selectCheapestModel 不跳过套餐专属,只看价格', () => {
    expect(selectCheapestModel([model('glm-highspeed', 0), model('cheap', 1)]).id).toBe('glm-highspeed')
    expect(selectCheapestModel([model('unpriced'), model('cheap', 1)]).id).toBe('cheap')
  })

  it('costScore:缺价 / NaN 视为最贵', () => {
    expect(costScore({} as never)).toBe(Number.POSITIVE_INFINITY)
    expect(costScore({ cost: { input: Number.NaN, output: 1 } } as never)).toBe(
      Number.POSITIVE_INFINITY,
    )
    expect(costScore(model('y', 1.5, 2.5))).toBe(4)
  })

  it('dedupeModels:同一个 id 只留第一个', () => {
    const list = dedupeModels([
      { id: 'a', name: 'first' },
      { id: 'b', name: 'b' },
      { id: 'a', name: 'second' },
    ] as never)
    expect(list).toEqual([{ id: 'a', name: 'first' }, { id: 'b', name: 'b' }])
  })
})

describe('mapEvent — pi-ai 事件 → 前端事件', () => {
  it('文本与思考的起承转合', () => {
    expect(mapEvent({ type: 'text_start' } as never)).toEqual({ type: 'text_start' })
    expect(mapEvent({ type: 'text_delta', delta: '你好' } as never)).toEqual({
      type: 'text_delta',
      delta: '你好',
    })
    expect(mapEvent({ type: 'text_end' } as never)).toEqual({ type: 'text_end' })
    expect(mapEvent({ type: 'thinking_start' } as never)).toEqual({ type: 'thinking_start' })
    expect(mapEvent({ type: 'thinking_delta', delta: '想一想' } as never)).toEqual({
      type: 'thinking_delta',
      delta: '想一想',
    })
    expect(mapEvent({ type: 'thinking_end' } as never)).toEqual({ type: 'thinking_end' })
  })

  it('工具调用:start 带 id 与 name(越界或不是工具块则没有事件)', () => {
    const call = { type: 'toolCall', id: 'call_1', name: 'search', arguments: {} }
    expect(
      mapEvent({ type: 'toolcall_start', partial: partial([call]), contentIndex: 0 } as never),
    ).toEqual({ type: 'toolcall_start', id: 'call_1', name: 'search' })
    expect(
      mapEvent({ type: 'toolcall_start', partial: partial([call]), contentIndex: 3 } as never),
    ).toBeNull()
    expect(
      mapEvent({
        type: 'toolcall_start',
        partial: partial([{ type: 'text', text: 'x' }]),
        contentIndex: 0,
      } as never),
    ).toBeNull()
    expect(
      mapEvent({ type: 'toolcall_delta', delta: '{"q":', partial: partial([]), contentIndex: 0 } as never),
    ).toEqual({ type: 'toolcall_delta', id: '', argsDelta: '{"q":' })
    expect(
      mapEvent({
        type: 'toolcall_end',
        toolCall: { id: 'call_1', name: 'search', arguments: '{}' },
        partial: partial([call]),
        contentIndex: 0,
      } as never),
    ).toEqual({ type: 'toolcall_end', id: 'call_1' })
  })

  it('done:用量与费用照搬,缺的字段按 0', () => {
    expect(
      mapEvent({
        type: 'done',
        reason: 'stop',
        message: partial([]),
      } as never),
    ).toEqual({
      type: 'done',
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      cost: 0,
    })
    expect(
      mapEvent({
        type: 'done',
        reason: 'stop',
        message: {
          usage: { input: 10, output: 20, cacheRead: 3, cacheWrite: 4, cost: { total: 0.5 } },
        },
      } as never),
    ).toEqual({
      type: 'done',
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 3, cacheWriteTokens: 4 },
      cost: 0.5,
    })
  })

  it('error:带原文与「可不可重试」;中断可重试,鉴权失败不可;原因不明写 Unknown error', () => {
    const errorOf = (errorMessage?: string, reason = 'error') =>
      mapEvent({ type: 'error', reason, error: { errorMessage } } as never)
    expect(errorOf('HTTP 502')).toEqual({ type: 'error', message: 'HTTP 502', retryable: true })
    expect(errorOf('401 Unauthorized')).toEqual({
      type: 'error',
      message: '401 Unauthorized',
      retryable: false,
    })
    expect(errorOf(undefined, 'aborted')).toEqual({
      type: 'error',
      message: 'Unknown error',
      retryable: true,
    })
    expect(errorOf(undefined)).toEqual({ type: 'error', message: 'Unknown error', retryable: false })
  })

  it('start 与不认识的事件类型不产生前端事件', () => {
    expect(mapEvent({ type: 'start' } as never)).toBeNull()
    expect(mapEvent({ type: 'something-new' } as never)).toBeNull()
  })
})

describe('占位消息与退避', () => {
  it('zeroedUsage 每次给一个新对象', () => {
    const a = zeroedUsage()
    const b = zeroedUsage()
    expect(a).not.toBe(b)
    a.cost.total = 9
    expect(b.cost.total).toBe(0)
    expect(b).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    })
  })

  it('createAssistantPlaceholder:只留角色 / 内容 / 模型信息,用量全零', () => {
    const msg = createAssistantPlaceholder('好的', { api: 'openai-completions', provider: 'openai', id: 'gpt-x' }, 123)
    expect(msg).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '好的' }],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-x',
      usage: zeroedUsage(),
      stopReason: 'stop',
      timestamp: 123,
    })
  })

  it('backoffDelayMs:基准 × 2^次数,再加 0~99 毫秒抖动', () => {
    for (const [base, attempt] of [
      [1000, 0],
      [1000, 3],
      [250, 5],
    ] as const) {
      for (let i = 0; i < 50; i++) {
        const d = backoffDelayMs(base, attempt)
        expect(d).toBeGreaterThanOrEqual(base * 2 ** attempt)
        expect(d).toBeLessThan(base * 2 ** attempt + 100)
      }
    }
  })

  it('extractPartialToolCall:越界与非工具块都返回 null', () => {
    expect(extractPartialToolCall(partial([{ type: 'text', text: 'x' }]), 0)).toBeNull()
    expect(extractPartialToolCall(partial([{ type: 'toolCall', id: 'a', name: 'n' }]), 1)).toBeNull()
    expect(extractPartialToolCall(partial([{ type: 'toolCall', id: 'a', name: 'n' }]), 0)).toEqual({
      id: 'a',
      name: 'n',
    })
  })
})

function partial(content: unknown[]) {
  return { role: 'assistant', content } as never
}

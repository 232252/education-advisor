// =============================================================
// batch 93 — 五个已读码核实的缺陷
// ①【隐私】save_memory 回执回显 entry.content(真名) — 工具不经 wrapTool,
//    真名随回执回流 LLM 上下文出域,违背"工具结果文本 真名→化名"承诺。
//    契约: guard 下回执含化名不含真名;落盘仍是真名(R2-08 不回归)。
// ②【隐私/可用性】escalate_to_main 飞书直推发出化名 S_001 —
//    班主任无法定位学生,紧急上报失去可行动性。契约: 直推文本还原真名;
//    main 队列文本保持化名(注入 main 运行提示,main 侧工具入参自行还原)。
// ③【数据损坏】cron:update 非字符串 expression 穿透校验 —
//    service 先 unschedule 再 Object.assign 再 schedule,validate(42) 抛
//    TypeError 时任务已被毁(enabled=true 永不调度+脏值落盘重启丢弃)。
//    契约: 非字符串表达式在 handler 拒绝,任务原样保留。
// ④【功能失效】Telegram finalize 遇 "message is not modified" 抛错 —
//    pipeline catch 走 fail 用错误提示覆盖已显示的正确回复。
//    契约: 该良性错误视为编辑成功(vendor/dsh-im 同口径);限流仍抛错。
// ⑤【功能失效】≥3 轮空输出被轮次闸判"已完成" — 静默空回复记 success。
//    契约: 空输出无论轮次都续跑(注释明言);aborted 仍不追问。
// ⑥【体验】save_memory 对天然以"…"结尾的短内容误报截断 —
//    存储截断是裸 slice 不追加省略号,endsWith('…') 判据错误。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const bridgeMock = vi.hoisted(() => ({
  execute: vi.fn(),
  hasPrivacyPassword: vi.fn(),
  getPrivacyPasswordEpoch: vi.fn(() => 0),
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: bridgeMock }))

const memoryMock = vi.hoisted(() => ({
  addEntry: vi.fn(async (_agentId: string, content: string, category: string) => ({
    id: 'm1',
    category,
    content,
    createdAt: Date.now(),
  })),
  getMemorySection: vi.fn(() => ''),
}))
vi.mock('../../src/main/services/agent/memory-service', () => ({
  memoryService: memoryMock,
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/tmp', isPackaged: false },
}))

import { answerLooksUnfinished } from '../../src/main/services/agent/continuation'
import { createEscalateToMainTool } from '../../src/main/services/agent/escalation-tool'
import { createMemoryTool } from '../../src/main/services/agent/memory-tool'
import {
  invalidatePrivacyGuardCache,
  PrivacyGuard,
} from '../../src/main/services/agent/privacy-guard'

const LIST_OUTPUT = {
  mappings: [{ entityType: 'S', pseudonym: 'S_001', realName: '王小明' }],
}

async function makeGuard(): Promise<PrivacyGuard> {
  invalidatePrivacyGuardCache()
  bridgeMock.execute.mockResolvedValue({ success: true, data: LIST_OUTPUT, stderr: '', exitCode: 0 })
  return PrivacyGuard.create()
}

function resultText(r: unknown): string {
  if (typeof r === 'string') return r
  const c = (r as { content?: Array<{ text?: string }> }).content
  return Array.isArray(c) ? c.map((x) => x.text ?? '').join('\n') : JSON.stringify(r)
}

describe('① save_memory 回执不得回灌真名', () => {
  it('guard 下回执含化名不含真名,落盘仍是真名', async () => {
    const guard = await makeGuard()
    const tool = createMemoryTool('main', guard)
    const r = await tool.execute('c1', { content: 'S_001 家长倾向晚间联系' } as never)
    const text = resultText(r)
    expect(text).toContain('S_001')
    expect(text).not.toContain('王小明')
    // 落盘侧真名(R2-08 回归锚)
    expect(memoryMock.addEntry).toHaveBeenCalledWith('main', '王小明 家长倾向晚间联系', 'fact')
  })

  it('无 guard 时回执原样(回归锚)', async () => {
    const tool = createMemoryTool('main')
    const r = await tool.execute('c2', { content: '家长偏好电话沟通' } as never)
    expect(resultText(r)).toContain('家长偏好电话沟通')
  })
})

describe('⑥ save_memory 截断误报', () => {
  it('天然以…结尾的短内容不报截断', async () => {
    const tool = createMemoryTool('main')
    const r = await tool.execute('c3', { content: '偏好简洁…' } as never)
    expect(resultText(r)).not.toContain('已被截断')
  })

  it('真截断(>500字)仍提示(回归锚)', async () => {
    const long = '字'.repeat(600)
    memoryMock.addEntry.mockImplementationOnce(async (_a: string, content: string, cat: string) => ({
      id: 'm2',
      category: cat,
      content: content.slice(0, 500),
      createdAt: Date.now(),
    }))
    const tool = createMemoryTool('main')
    const r = await tool.execute('c4', { content: long } as never)
    expect(resultText(r)).toContain('已被截断')
  })
})

describe('② escalate_to_main 飞书直推还原真名', () => {
  it('guard 下直推文本含真名;main 队列保持化名', async () => {
    const guard = await makeGuard()
    const enqueueMainReport = vi.fn(async () => true)
    const sendFeishuAlert = vi.fn(async () => ({ success: true }))
    const tool = createEscalateToMainTool(
      { enqueueMainReport, sendFeishuAlert },
      { sourceAgentId: 'psychology' },
      guard,
    )
    await tool.execute('c5', {
      severity: 'critical',
      summary: 'S_001 出现高危心理信号',
      detail: '建议今日内面谈 S_001',
    } as never)
    expect(sendFeishuAlert).toHaveBeenCalledTimes(1)
    const pushed = sendFeishuAlert.mock.calls[0][0] as unknown as string
    expect(pushed).toContain('王小明')
    expect(pushed).not.toContain('S_001')
    // main 队列注入运行提示,保持化名(main 侧工具入参自行还原)
    const queued = enqueueMainReport.mock.calls[0][0] as unknown as string
    expect(queued).toContain('S_001')
  })

  it('无 guard 时直推原样(回归锚)', async () => {
    const enqueueMainReport = vi.fn(async () => true)
    const sendFeishuAlert = vi.fn(async () => ({ success: true }))
    const tool = createEscalateToMainTool({ enqueueMainReport, sendFeishuAlert }, { sourceAgentId: 'psychology' })
    await tool.execute('c6', { severity: 'warning', summary: '学生情绪低落' } as never)
    expect(sendFeishuAlert.mock.calls[0][0] as unknown as string).toContain('学生情绪低落')
  })
})

describe('④ Telegram not-modified 良性错误', () => {
  it('finalize 同文本报 not modified 视为成功,不抛错', async () => {
    vi.resetModules()
    const jsonFetch = vi.fn(async (url: string) => {
      if (String(url).includes('sendMessage')) {
        return { ok: true, status: 200, json: { ok: true, result: { message_id: 7 } }, text: '' }
      }
      return {
        ok: false,
        status: 400,
        json: {
          ok: false,
          description: 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message',
        },
        text: '',
      }
    })
    vi.doMock('../../src/main/services/channels/adapters/_shared/bot-http', () => ({
      jsonFetch,
      outboundText: (c: { text: string }) => c.text,
      proxyHint: () => '',
    }))
    const { createTelegramAdapter } = await import(
      '../../src/main/services/channels/adapters/telegram/index'
    )
    const adapter = createTelegramAdapter()
    ;(adapter as unknown as { token: string }).token = 'test-token'
    const msg = {
      channel: 'telegram',
      providerMessageId: '1',
      chat: { id: '123', type: 'p2p' },
      sender: { id: 'u1', name: '家长' },
      text: '问题',
      attachments: [],
      receivedAt: Date.now(),
      raw: {},
    } as never
    const session = await adapter.createReplySession(msg, '思考中...')
    await expect(session.finalize('最终答案')).resolves.toBeUndefined()
    vi.doUnmock('../../src/main/services/channels/adapters/_shared/bot-http')
    vi.resetModules()
  })
})

describe('⑤ 空输出续跑不受轮次闸限制', () => {
  it('3 轮后空输出仍要续跑', () => {
    expect(answerLooksUnfinished({ outputLength: 0, turnCount: 3, stopReason: 'stop' })).toBe(true)
    expect(answerLooksUnfinished({ outputLength: 0, turnCount: 7, stopReason: '' })).toBe(true)
  })

  it('aborted 空输出不追问(回归锚)', () => {
    expect(answerLooksUnfinished({ outputLength: 0, turnCount: 5, stopReason: 'aborted' })).toBe(
      false,
    )
  })

  it('多轮有正文的 stop 仍视为完成(回归锚)', () => {
    expect(answerLooksUnfinished({ outputLength: 200, turnCount: 5, stopReason: 'stop' })).toBe(
      false,
    )
  })
})

// =============================================================
// batch 33 — 流水线空会话(投递过期)不得静默丢回复
// createSession 抛错(投递信息过期)→ chat-queue 置 session=null;
// onBatch 照常跑 Agent,session?.finalize 成空操作,终稿/文件确认全丢。
// 契约: session=null 时经 sendText 兜底送达终稿/确认/错误。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => 'C:/tmp/pipeline-null-test'), isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { createChannelPipeline } from '../../src/main/services/channels/bridge/pipeline'

function makeDeps(overrides: Record<string, unknown> = {}) {
  return {
    router: { dispatch: vi.fn(async () => '') },
    commandContext: {} as never,
    sendText: vi.fn(async () => {}),
    createSession: vi.fn(),
    downloadAttachment: vi.fn(async () => ({ ok: false, error: 'n/a' })),
    filesDir: '/tmp',
    onProcessingStart: vi.fn(),
    onProcessingEnd: vi.fn(),
    activeSessions: new Set(),
    recentFiles: { note: vi.fn(), fresh: vi.fn(() => []) },
    runStream: vi.fn(async (_prompt: string, onChunk: (t: string) => void) => {
      onChunk('最终回复内容')
      return '最终回复内容'
    }),
    channelLabel: '测试渠道',
    ...overrides,
  } as never
}

function item(text: string, attachments: unknown[] = []) {
  return {
    parsed: {
      messageId: 'msg-1',
      chatId: 'chat-1',
      chatType: 'p2p',
      text,
      attachments,
    },
  } as never
}

describe('createChannelPipeline — 空会话兜底', () => {
  it('文字批 session=null → Agent 终稿经 sendText 送达', async () => {
    const deps = makeDeps()
    const pipeline = createChannelPipeline(deps)
    await pipeline.onBatch({ items: [item('帮我分析成绩')], session: null })
    expect(deps.runStream).toHaveBeenCalled()
    expect(deps.sendText).toHaveBeenCalledWith('msg-1', '最终回复内容')
  })

  it('纯文件批 session=null → 收悉确认经 sendText 送达', async () => {
    const deps = makeDeps({
      downloadAttachment: vi.fn(async () => ({
        ok: true,
        saved: { name: '名单.csv', path: '/tmp/名单.csv', bytes: 10 },
      })),
    })
    const pipeline = createChannelPipeline(deps)
    await pipeline.onBatch({
      items: [item('', [{ fileKey: 'k', kind: 'file' }])],
      session: null,
    })
    expect(deps.sendText).toHaveBeenCalled()
    const [, text] = (deps.sendText as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(text).toContain('名单.csv')
  })

  it('处理出错 session=null → 错误经 sendText 送达', async () => {
    const deps = makeDeps({
      runStream: vi.fn(async () => {
        throw new Error('agent 崩了')
      }),
    })
    const pipeline = createChannelPipeline(deps)
    await pipeline.onBatch({ items: [item('你好')], session: null })
    expect(deps.sendText).toHaveBeenCalled()
    const [, text] = (deps.sendText as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(text).toContain('agent 崩了')
  })
})
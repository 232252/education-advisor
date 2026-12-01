// =============================================================
// batch 104 — agent 事件预览截断劈代理对(batch96 漏网消费方)
// event-collector toolResultPreview/argsPreview slice(0,200/300)、
// delegate-tool 输出 slice(0,8000): emoji 跨切口产生孤立 surrogate
// 经 IPC 到渲染端乱码。契约: 预览无孤立代理项;短文本原样。
// 通过 collectAgentEvents 真实事件流驱动(不 mock 内部函数)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/electron-mock')).electronMock())
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  logChat: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const { createEventCollector } = await import('../../src/main/services/agent/event-collector')
const { addWebUiFanoutListener } = await import('../../src/main/ipc/broadcast')

// JSON.stringify 把孤代理转义为 \udXXX 文本,须按转义形态检测
const LONE = /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i

function collect(events: unknown[]) {
  const sent: Array<Record<string, unknown>> = []
  const unsubscribe = addWebUiFanoutListener((_channel, payload) =>
    sent.push(payload as Record<string, unknown>),
  )
  const win = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const collector = createEventCollector(win as never, 'a1')
  for (const e of events) collector.handler(e as never)
  collector.flushPendingOutput()
  unsubscribe()
  return sent
}

describe('event-collector 预览 — 码点安全', () => {
  it('工具结果第 200 单元为高代理时预览无孤立代理', () => {
    const text = `${'a'.repeat(199)}😀${'b'.repeat(50)}`
    const sent = collect([
      {
        type: 'tool_execution_end',
        toolName: 't',
        isError: false,
        result: { content: [{ type: 'text', text }] },
      },
    ])
    const blob = JSON.stringify(sent)
    expect(blob.length).toBeGreaterThan(10)
    expect(LONE.test(blob)).toBe(false)
  })

  it('工具 args 第 300 单元为高代理时预览无孤立代理', () => {
    const text = `${'x'.repeat(299)}😀${'y'.repeat(50)}`
    const sent = collect([
      { type: 'tool_execution_start', toolName: 'write_excel', args: { data: text } },
    ])
    const blob = JSON.stringify(sent)
    expect(blob.length).toBeGreaterThan(10)
    expect(LONE.test(blob)).toBe(false)
  })

  it('短文本原样(回归锚)', () => {
    const sent = collect([
      {
        type: 'tool_execution_end',
        toolName: 't',
        isError: false,
        result: { content: [{ type: 'text', text: '正常结果' }] },
      },
    ])
    expect(JSON.stringify(sent)).toContain('正常结果')
  })
})

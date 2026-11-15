// =============================================================
// batch 41 — HistoryTab 中止记录不得误标"超时"
// status 含 'aborted'(RunTab 停止按钮真实可达),else 分支一律显示
// "超时"。契约: aborted 显示"已中止",timeout 才显示"超时"。
// =============================================================

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (key: string, fallback?: string) => fallback ?? key, lang: 'zh' }),
}))
vi.mock('../../../../src/renderer/components/Markdown', () => ({
  Markdown: ({ children }: { children: string }) => <div>{children}</div>,
}))

import { HistoryTab } from '../../../../src/renderer/pages/Agents/components/HistoryTab'

function exec(status: string) {
  return {
    id: `e_${status}`,
    agentId: 'ag1',
    prompt: '测试指令',
    status,
    startedAt: Date.now(),
    durationMs: 1000,
    tokenUsage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
    cost: 0,
    output: '',
  } as never
}

describe('HistoryTab — 状态文案', () => {
  it('aborted 记录显示"已中止"而非"超时"', () => {
    render(<HistoryTab executions={[exec('aborted')]} />)
    expect(screen.getByText('已中止')).toBeTruthy()
    expect(screen.queryByText('超时')).toBeNull()
  })

  it('timeout 记录仍显示"超时"(回归锚)', () => {
    render(<HistoryTab executions={[exec('timeout')]} />)
    expect(screen.getByText('超时')).toBeTruthy()
  })

  it('success/error 文案不变(回归锚)', () => {
    render(<HistoryTab executions={[exec('success'), exec('error')]} />)
    expect(screen.getByText('成功')).toBeTruthy()
    expect(screen.getByText('错误')).toBeTruthy()
  })
})
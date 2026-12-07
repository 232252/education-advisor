// =============================================================
// ChatToolbar — 思考档位下拉只列该模型有的档，提示说实话
// 2026-12-07 缺陷形态：对不能关闭思考的模型（MiniMax-M3.1-Flash 等）照样列「关」，
// 教师选「关」时提示「这一轮按关闭发送」，实际发的是不带档位 = 厂商默认（最高档）。
// =============================================================

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// ModelSelector 挂载即拉 provider 列表，测试环境补 IPC 桩
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    ai: {
      listProviders: async () => [],
      listModels: async () => [],
      getDshRoute: async () => null,
    },
    settings: { get: async () => ({ models: {} }) },
  }),
}))

import { ChatToolbar } from '../../../../src/renderer/pages/Chat/components/ChatToolbar'

afterEach(() => cleanup())

function mount(thinkingLevel: string, reasoningLevels: readonly string[] | null) {
  render(
    <ChatToolbar
      enabledAgents={[{ id: 'main', name: '教育参谋', role: '班主任' } as never]}
      selectedAgentId="main"
      onSelectAgent={() => {}}
      thinkingLevel={thinkingLevel}
      reasoningLevels={reasoningLevels}
      onThinkingLevelChange={() => {}}
      selectedProvider="minimax-cn"
      selectedModel="MiniMax-M3.1-Flash"
      onModelSelect={() => {}}
      onClearMessages={() => {}}
    />,
  )
  // 思考档位下拉有无障碍名称；title 是给鼠标悬停看的提示
  return screen.getByLabelText('思考级别') as HTMLSelectElement
}

describe('ChatToolbar 思考档位', () => {
  it('不能关闭思考的模型：下拉里没有「关」，只列低 ~ 极限', () => {
    const select = mount('medium', ['low', 'medium', 'high', 'xhigh', 'max'])
    const options = [...select.options].map((o) => o.textContent)
    expect(options).toEqual(['思考 低', '思考 中', '思考 高', '思考 最高', '思考 极限'])
    expect(select.value).toBe('medium')
    expect(select.title).toBe('思考级别')
  })

  it('存着「关」时显示实际会发的最低档，提示写明原选的是什么', () => {
    const select = mount('off', ['low', 'medium', 'high', 'xhigh', 'max'])
    expect(select.value).toBe('low')
    expect(select.title).toBe('这个模型没有「关」这一档，这一轮按「低」发送')
  })

  it('存着该模型没有的中间档时升到最近的可用档', () => {
    const select = mount('medium', ['off', 'low', 'high'])
    expect(select.value).toBe('high')
    expect(select.title).toBe('这个模型没有「中」这一档，这一轮按「高」发送')
  })

  it('模型没有档位信息（自定义模型）时列全部档，「关」照常可选', () => {
    const select = mount('off', null)
    expect([...select.options].map((o) => o.value)).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(select.value).toBe('off')
  })
})

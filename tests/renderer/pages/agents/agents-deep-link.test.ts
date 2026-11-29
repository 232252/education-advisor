// =============================================================
// batch 262 — 全局搜索 / 通知跳转带来的 agent_id,列表还没拿到时不丢
// 缺陷: useAgentsData 的跳转 effect 在「没在加载、列表为空」时把 agent_id 清掉 ——
//       列表拉取失败(启动时数据引擎没起来)也是这个形状:参数一清,教师点刷新
//       拉到列表后不会再选中,这次跳转静默丢失。
// 契约: 列表为空时参数留着;列表到手后 —— 找得到就选中并清参数,找不到才清参数。
// =============================================================

import { createElement, type ReactNode } from 'react'
import { act } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentListItem } from '@shared/types'
import { setWindowApi, clearWindowApi } from '../../helpers/window-api'
import { useAgentsData } from '../../../../src/renderer/pages/Agents/hooks/useAgentsData'
import { useAgentStore } from '../../../../src/renderer/stores/agent/store'
import { makeAgent as makeAgentBase } from '../../__fixtures__/make'

const apiMocks = vi.hoisted(() => ({
  agentList: vi.fn(),
  agentGet: vi.fn(),
}))

// 历史签名为 (id, enabled) 且 name 由 id 推导,用适配器保持原值
const makeAgent = (id: string): AgentListItem => makeAgentBase({ id, name: `agent-${id}`, role: 'r', description: 'd', enabled: true })

const a1 = makeAgent('a1')
const a2 = makeAgent('a2')

function resetStore() {
  useAgentStore.setState({
    agents: [],
    loading: false,
    selectedAgentId: null,
    selectedDetail: null,
    detailLoading: false,
    _statusListeners: new Set(),
  })
}

function renderAt(url: string) {
  return renderHook(
    () => {
      const [searchParams] = useSearchParams()
      return { urlAgentId: searchParams.get('agent_id'), ...useAgentsData() }
    },
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(MemoryRouter, { initialEntries: [url] }, children),
    },
  )
}

describe('useAgentsData — agent_id 跳转', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetStore()
    apiMocks.agentGet.mockResolvedValue({ id: 'a1' })
    setWindowApi({ agent: { list: apiMocks.agentList, get: apiMocks.agentGet } })
  })

  afterEach(() => {
    resetStore()
    clearWindowApi()
  })

  it('列表还是空的(拉取失败后的形状):参数留着;刷新拿到列表后选中并清参数', async () => {
    apiMocks.agentList.mockResolvedValue([a1, a2])
    const { result } = renderAt('/agents?agent_id=a1')

    expect(result.current.urlAgentId).toBe('a1')
    expect(result.current.selectedAgentId).toBeNull()

    await act(async () => {
      await result.current.fetchAgents()
    })

    await waitFor(() => {
      expect(result.current.selectedAgentId).toBe('a1')
    })
    expect(result.current.urlAgentId).toBeNull()
  })

  it('列表到了却没有这个 agent:清参数,不改选中', async () => {
    useAgentStore.setState({ agents: [a2] })
    const { result } = renderAt('/agents?agent_id=gone')

    await waitFor(() => {
      expect(result.current.urlAgentId).toBeNull()
    })
    expect(result.current.selectedAgentId).toBeNull()
    expect(apiMocks.agentGet).not.toHaveBeenCalled()
  })

  it('列表到了且有这个 agent:选中并清参数', async () => {
    useAgentStore.setState({ agents: [a2, a1] })
    const { result } = renderAt('/agents?agent_id=a1')

    await waitFor(() => {
      expect(result.current.selectedAgentId).toBe('a1')
    })
    expect(result.current.urlAgentId).toBeNull()
    expect(apiMocks.agentGet).toHaveBeenCalledWith('a1')
  })
})

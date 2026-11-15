// =============================================================
// batch 36 — 事件搜索须有过期响应守卫
// performSearch 无代际守卫:连续改关键词,旧查询响应后到覆盖新结果。
// 防抖只延迟发起不拦截在途请求。契约: 仅最新一次搜索响应可写结果。
// =============================================================

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const searchMock = vi.fn()

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  setWindowApi({ eaa: { search: searchMock, range: vi.fn() } })
})
afterEach(() => {
  clearWindowApi()
})

import { EventsTab } from '../../../../src/renderer/pages/Students/tabs/EventsTab'

function rec(note: string, delta = 1) {
  return {
    event_id: note,
    name: '张三',
    entity_id: 'e1',
    timestamp: '2026-01-01T00:00:00Z',
    event_type: 'ConductBonus',
    reason_code: 'R1',
    original_reason: 'r',
    score_delta: delta,
    note,
    tags: [],
    operator: 'op',
    is_valid: true,
    reverted_by: null,
  }
}

function Wrapper() {
  const [q, setQ] = useState('')
  return (
    <EventsTab
      events={[]}
      eventFilter="all"
      onFilterChange={() => {}}
      timeRange="all"
      onTimeRangeChange={() => {}}
      reasonCodes={[]}
      studentName="张三"
      searchQuery={q}
      onSearchQueryChange={setQ}
      dateStart=""
      onDateStartChange={() => {}}
      dateEnd=""
      onDateEndChange={() => {}}
      onRefresh={() => {}}
    />
  )
}

describe('EventsTab — 搜索过期响应守卫', () => {
  it('旧查询晚到不覆盖新查询结果', async () => {
    let resolveOld: (v: unknown) => void = () => {}
    searchMock
      .mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
      .mockImplementationOnce(async () => ({ success: true, data: { events: [rec('新结果', 2)] } }))
    render(<Wrapper />)
    const input = screen.getByRole('textbox') as HTMLInputElement
    fireEvent.change(input, { target: { value: '旧' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    fireEvent.change(input, { target: { value: '新' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    // note 仅展开态渲染,折叠态用分数区分: 新=+2.0 旧=+1.0
    await waitFor(() => expect(screen.getByText('+2.0')).toBeDefined())
    await act(async () => {
      resolveOld({ success: true, data: { events: [rec('旧结果', 1)] } })
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(screen.queryByText('+1.0')).toBeNull()
    expect(screen.getByText('+2.0')).toBeDefined()
  })
})
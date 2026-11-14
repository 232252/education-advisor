// =============================================================
// EventsTab — 学生档案事件页口径
// 1) search/range 是全校口径,结果必须按当前学生过滤,
//    否则学生 A 的档案页混入学生 B 的事件。
// 2) reverted 标记必须含 reverted_by(已撤销事件不再显示撤销入口,
//    否则二次撤销必报错)。
// =============================================================

import type { EAAEventRecord } from '@shared/types'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeEvent } from '../../__fixtures__/make'

const mocks = vi.hoisted(() => ({
  range: vi.fn(),
  search: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    eaa: { range: mocks.range, search: mocks.search, revertEvent: vi.fn() },
  }),
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { EventsTab } from '../../../../src/renderer/pages/Students/tabs/EventsTab'

function rec(overrides: Partial<EAAEventRecord>): EAAEventRecord {
  return makeEvent({ entity_id: 'e1', ...overrides }) as EAAEventRecord
}

/** 受控包装: 日期/搜索状态由包装持有,两个日期一次性设齐触发范围查询 */
function renderTab() {
  function Wrapper() {
    const [searchQuery, setSearchQuery] = useState('')
    const [dateStart, setDateStart] = useState('')
    const [dateEnd, setDateEnd] = useState('')
    return (
      <EventsTab
        events={[]}
        eventFilter="all"
        onFilterChange={vi.fn()}
        timeRange="all"
        onTimeRangeChange={vi.fn()}
        reasonCodes={[]}
        studentName="张三"
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        dateStart={dateStart}
        onDateStartChange={setDateStart}
        dateEnd={dateEnd}
        onDateEndChange={setDateEnd}
        onRefresh={vi.fn()}
      />
    )
  }
  return render(<Wrapper />)
}

/** 一次性设置完整日期范围(避免闭包时序导致查询不触发) */
function setFullDateRange(container: HTMLElement) {
  const dates = container.querySelectorAll('input[type="date"]')
  fireEvent.change(dates[0], { target: { value: '2026-01-01' } })
  fireEvent.change(dates[1], { target: { value: '2026-01-31' } })
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('EventsTab — 搜索/范围结果按学生过滤', () => {
  it('日期范围查询只展示当前学生的事件', async () => {
    mocks.range.mockResolvedValue({
      success: true,
      data: {
        events: [
          rec({ event_id: 'a1', name: '张三', reason_code: 'ZHANGSAN_ONLY' }),
          rec({ event_id: 'b1', name: '李四', reason_code: 'LISI_ONLY' }),
        ],
      },
    })
    const { container } = renderTab()
    setFullDateRange(container)
    await waitFor(() => expect(mocks.range).toHaveBeenCalled(), { timeout: 5000 })
    await waitFor(() => {
      expect(screen.getByText('ZHANGSAN_ONLY')).toBeDefined()
    })
    expect(screen.queryByText('LISI_ONLY')).toBeNull()
  })

  it('关键词搜索只展示当前学生的事件', async () => {
    mocks.search.mockResolvedValue({
      success: true,
      data: {
        events: [
          rec({ event_id: 'a1', name: '张三', reason_code: 'ZHANGSAN_ONLY' }),
          rec({ event_id: 'b1', name: '李四', reason_code: 'LISI_ONLY' }),
        ],
      },
    })
    renderTab()
    fireEvent.change(screen.getByPlaceholderText(/搜索事件/), { target: { value: '获奖' } })
    await waitFor(() => expect(mocks.search).toHaveBeenCalled(), { timeout: 5000 })
    await waitFor(() => {
      expect(screen.getByText('ZHANGSAN_ONLY')).toBeDefined()
    })
    expect(screen.queryByText('LISI_ONLY')).toBeNull()
  })
})

describe('EventsTab — 撤销标记', () => {
  it('reverted_by 非空的事件标记已撤销,不再显示撤销入口', async () => {
    mocks.range.mockResolvedValue({
      success: true,
      data: {
        events: [
          rec({ event_id: 'a1', name: '张三', reason_code: 'REVERTED_MARK', reverted_by: 'rev-1' }),
        ],
      },
    })
    const { container } = renderTab()
    setFullDateRange(container)
    await waitFor(() => expect(mocks.range).toHaveBeenCalled(), { timeout: 5000 })
    await waitFor(() => {
      expect(screen.getByText('REVERTED_MARK')).toBeDefined()
    })
    // 已撤销徽标可见
    expect(screen.getByText('已撤销')).toBeDefined()
    // 展开卡片后,撤销入口不得出现(否则二次撤销必报错)
    fireEvent.click(screen.getByText('REVERTED_MARK'))
    expect(screen.queryByText('撤销此事件')).toBeNull()
  })
})
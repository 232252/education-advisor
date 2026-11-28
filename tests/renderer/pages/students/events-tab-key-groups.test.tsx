// =============================================================
// batch 152 — EventsTab 筛选按钮 key 唯一性(类型筛选 vs 时间筛选)
//
// 缺陷:类型筛选与时间筛选共用同一 filterBtn 渲染器且都用 key={val},
// 两个「全部(all)」按钮落在同一个父节点的 children 里 —— React 判定 key 重复,
// 会复用/漏渲染子节点:教师可能看到筛选按钮错位,或点「时间:全部」时高亮错按钮。
// 全量跑测原本看不出来(console.error 被全局静默,batch152 起改为违规即失败)。
//
// 本测试锁行为(不是锁实现):两个「全部」必须各自独立可点且回调到各自分组。
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ range: vi.fn(), search: vi.fn() }))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({ eaa: { range: mocks.range, search: mocks.search, revertEvent: vi.fn() } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)

import { EventsTab } from '../../../../src/renderer/pages/Students/tabs/EventsTab'

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

function renderTab(overrides: Partial<Parameters<typeof EventsTab>[0]> = {}) {
  const onFilterChange = vi.fn()
  const onTimeRangeChange = vi.fn()
  render(
    <EventsTab
      events={[]}
      eventFilter="all"
      onFilterChange={onFilterChange}
      timeRange="all"
      onTimeRangeChange={onTimeRangeChange}
      reasonCodes={[]}
      studentName="张三"
      searchQuery=""
      onSearchQueryChange={vi.fn()}
      dateStart=""
      onDateStartChange={vi.fn()}
      dateEnd=""
      onDateEndChange={vi.fn()}
      onRefresh={vi.fn()}
      {...overrides}
    />,
  )
  return { onFilterChange, onTimeRangeChange }
}

describe('EventsTab — 「全部」按钮按分组独立', () => {
  it('类型「全部」与时间「全部」是两个独立按钮,点击各自回调各自分组', () => {
    const { onFilterChange, onTimeRangeChange } = renderTab()
    const allButtons = screen.getAllByRole('button', { name: '全部' })
    expect(allButtons).toHaveLength(2)

    // 顺序即 DOM 顺序:类型组在前、时间组在后
    fireEvent.click(allButtons[0] as HTMLElement)
    expect(onFilterChange).toHaveBeenCalledWith('all')
    expect(onTimeRangeChange).not.toHaveBeenCalled()

    fireEvent.click(allButtons[1] as HTMLElement)
    expect(onTimeRangeChange).toHaveBeenCalledWith('all')
  })

  it('时间组其他档位仍回调时间分组(改 key 未破坏分组语义)', () => {
    const { onTimeRangeChange, onFilterChange } = renderTab()
    fireEvent.click(screen.getByRole('button', { name: '本周' }))
    expect(onTimeRangeChange).toHaveBeenCalledWith('week')
    expect(onFilterChange).not.toHaveBeenCalled()
  })

  it('类型组其他档位仍回调类型分组', () => {
    const { onFilterChange, onTimeRangeChange } = renderTab()
    fireEvent.click(screen.getByRole('button', { name: '加分' }))
    expect(onFilterChange).toHaveBeenCalledWith('bonus')
    expect(onTimeRangeChange).not.toHaveBeenCalled()
  })
})

// =============================================================
// batch 255 — LoadFailedBanner:「N 项数据加载失败」条的共用件
//
// DashboardPage 里有一条按 errors 画的失败条,AcademicsPage / 班级成绩分析没有 —— 同一件事
// 各写各的容易漏。抽成一个组件:errors 为空什么都不画;有就列出失败的 key 并给重试。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { LoadFailedBanner } from '../../../src/renderer/components/LoadFailedBanner'

describe('LoadFailedBanner', () => {
  it('errors 为空 → 什么都不画', () => {
    const { container } = render(<LoadFailedBanner errors={{}} onRetry={() => {}} />)
    expect(container.innerHTML).toBe('')
  })

  it('有失败的 key → 画 N 项与名字(batch260 起是教师看得懂的名字),点重试调 onRetry', () => {
    const onRetry = vi.fn()
    render(
      <LoadFailedBanner errors={{ stats: new Error('x'), ranking: new Error('y') }} onRetry={onRetry} />,
    )
    const banner = screen.getByRole('status')
    expect(banner.textContent).toContain('2 项数据加载失败')
    expect(banner.textContent).toContain('操行统计')
    expect(banner.textContent).toContain('排行榜')
    expect(banner.textContent).not.toContain('stats')
    fireEvent.click(screen.getByText('重试'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('值为 undefined 的 key 不算失败', () => {
    render(<LoadFailedBanner errors={{ stats: undefined }} onRetry={() => {}} />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})

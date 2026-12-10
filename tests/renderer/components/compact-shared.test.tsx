// =============================================================
// 紧凑布局 (ADR 0015) — 共用件在窄屏下的改法, 以及桌面写法不变
// 覆盖: PageHeader 操作区换行 + 返回键、Tabs 可横滚、SettingRow 上下堆叠、
//       SplitPane 上下堆叠 (不再是左右分栏)、按钮带上紧凑布局的触控尺寸钩子
// useCompactLayout 整体替换成可切换的开关: 同一组断言分别在真 / 假下跑,
//       「桌面不变」不只是口头保证。
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

import { Button } from '../../../src/renderer/components/Button'
import { PageHeader } from '../../../src/renderer/components/PageHeader'
import { SplitPane } from '../../../src/renderer/components/SplitPane'
import { Tabs } from '../../../src/renderer/components/Tabs'
import { btnStyle } from '../../../src/renderer/lib/ui-utils'
import { SettingRow } from '../../../src/renderer/pages/Settings/components/SettingRow'

afterEach(cleanup)

function pageHeader(): HTMLElement {
  render(
    <PageHeader
      title="学生管理"
      actions={
        <>
          <Button>添加</Button>
          <Button variant="secondary">刷新</Button>
        </>
      }
    />,
  )
  return screen.getByRole('heading', { name: '学生管理' }).parentElement?.parentElement as HTMLElement
}

describe('紧凑布局下的共用件', () => {
  it('PageHeader: 操作区换到标题下方并自己折行', () => {
    layout.compact = true
    const header = pageHeader()
    const actions = header.querySelector(':scope > div:last-child') as HTMLElement
    expect(actions.className).toContain('basis-full')
    expect(actions.className).toContain('flex-wrap')
  })

  it('PageHeader: 给了 onBack 就在标题左边画返回键', () => {
    layout.compact = true
    const onBack = vi.fn()
    render(<PageHeader size="sm" title="张三" onBack={onBack} />)
    fireEvent.click(screen.getByTestId('page-back'))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '返回' })).toBeTruthy()
  })

  it('Tabs: 标签栏可横向滚动, 标签不换行不收缩', () => {
    layout.compact = true
    render(
      <Tabs
        tabs={[
          { key: 'a', label: '概览' },
          { key: 'b', label: '家校沟通' },
        ]}
        active="a"
        onChange={vi.fn()}
        label="学生档案"
        idPrefix="t"
      />,
    )
    const tablist = screen.getByRole('tablist')
    expect(tablist.className).toContain('overflow-x-auto')
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab.className).toContain('shrink-0')
      expect(tab.className).toContain('whitespace-nowrap')
    }
  })

  it('SettingRow: 说明在上、控件在下, 控件这一行允许收缩', () => {
    layout.compact = true
    const { container } = render(
      <SettingRow label="定时任务总开关" path="general.schedulerEnabled">
        <input aria-label="值" />
      </SettingRow>,
    )
    const row = container.firstElementChild as HTMLElement
    expect(row.className).toContain('flex-col')
    const control = row.querySelector('.setting-row-control') as HTMLElement
    expect(control.className).toContain('min-w-0')
    expect(control.querySelector('input')).toBeTruthy()
  })

  it('SplitPane: 上下堆叠, 没有拖拽分隔条', () => {
    layout.compact = true
    const { container } = render(
      <SplitPane storageKey="test.split" defaultRatio={0.5}>
        <p>左栏</p>
        <p>右栏</p>
      </SplitPane>,
    )
    const stacked = screen.getByTestId('split-pane-stacked')
    expect(stacked.className).toContain('flex-col')
    expect(container.textContent).toContain('左栏')
    expect(container.textContent).toContain('右栏')
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('Button 与 btnStyle 都带上触控尺寸钩子 (globals.css 在窄屏下据此给 40px)', () => {
    layout.compact = true
    render(<Button data-testid="b">保存</Button>)
    expect(screen.getByTestId('b').className).toContain('ea-btn')
    expect(btnStyle('ghost')).toContain('ea-btn')
  })
})

describe('桌面布局下这些共用件保持原样', () => {
  it('PageHeader: 操作区留在标题右边, 不折行', () => {
    layout.compact = false
    const header = pageHeader()
    const actions = header.querySelector(':scope > div:last-child') as HTMLElement
    expect(actions.className).toContain('flex-shrink-0')
    expect(actions.className).not.toContain('flex-wrap')
  })

  it('PageHeader: 没传 onBack 就没有返回键 (各页面只在紧凑布局下才传)', () => {
    layout.compact = false
    render(<PageHeader size="sm" title="张三" />)
    expect(screen.queryByTestId('page-back')).toBeNull()
  })

  it('Tabs / SettingRow / SplitPane 走原来的写法', () => {
    layout.compact = false
    render(
      <Tabs
        tabs={[{ key: 'a', label: '概览' }]}
        active="a"
        onChange={vi.fn()}
        label="学生档案"
        idPrefix="t"
      />,
    )
    expect(screen.getByRole('tablist').className).not.toContain('overflow-x-auto')
    cleanup()
    const { container } = render(
      <SettingRow label="定时任务总开关" path="general.schedulerEnabled">
        <input aria-label="值" />
      </SettingRow>,
    )
    expect((container.firstElementChild as HTMLElement).className).not.toContain('flex-col')
    expect(container.querySelector('.setting-row-control')).toBeNull()
    cleanup()
    render(
      <SplitPane storageKey="test.split2" defaultRatio={0.5}>
        <p>左栏</p>
        <p>右栏</p>
      </SplitPane>,
    )
    expect(screen.queryByTestId('split-pane-stacked')).toBeNull()
  })
})

describe('SplitPane — 左栏不显示 (紧凑布局下选了详情就整屏看详情, ADR 0025)', () => {
  const pane = (hideLeft: boolean) => (
    <SplitPane storageKey="test.split.hide" defaultRatio={0.38} hideLeft={hideLeft}>
      <p>左栏</p>
      <p>右栏</p>
    </SplitPane>
  )
  /** 根下三个盒子的类名: 左栏、分隔条、右栏 */
  const boxes = (container: HTMLElement): string[][] =>
    [...(container.firstElementChild?.children ?? [])].map((el) => el.className.split(/\s+/))

  it('紧凑布局: 右栏独占, 左栏与分隔条藏着, 不上下堆叠', () => {
    layout.compact = true
    const { container } = render(pane(true))
    expect(screen.queryByTestId('split-pane-stacked')).toBeNull()
    const [left, separator, right] = boxes(container)
    expect(left).toContain('hidden')
    expect(separator).toContain('hidden')
    expect(right).toEqual(['min-w-0', 'flex-1', 'overflow-hidden'])
    // 藏起来的左栏不占宽度, 分隔条不进 Tab 序
    const [leftBox, separatorBox] = [...(container.firstElementChild?.children ?? [])]
    expect((leftBox as HTMLElement).getAttribute('style')).toBeNull()
    expect(separatorBox.getAttribute('tabindex')).toBe('-1')
  })

  it('跨过断点 (平板转屏): 外壳换回去, 右栏还是原来那个元素、还在原来的位置上', () => {
    layout.compact = true
    const { container, rerender } = render(pane(true))
    const rightBefore = screen.getByText('右栏').parentElement
    layout.compact = false
    rerender(pane(false))
    expect(screen.getByText('右栏').parentElement).toBe(rightBefore)
    expect(screen.getByText('右栏').parentElement?.parentElement).toBe(container.firstElementChild)
    const [left, separator] = boxes(container)
    expect(left).not.toContain('hidden')
    expect(separator).not.toContain('hidden')
  })

  it('桌面布局的结构与类名钉住 (不给 hideLeft 时逐字节不变)', () => {
    layout.compact = false
    const { container } = render(pane(false))
    const root = container.firstElementChild as HTMLElement
    expect(root.className).toBe('flex min-w-0 overflow-hidden')
    const [left, separator, right] = boxes(container)
    expect(left.join(' ')).toBe('min-w-0 shrink-0 overflow-hidden')
    expect(right.join(' ')).toBe('min-w-0 flex-1 overflow-hidden')
    expect(separator.join(' ')).toBe(
      'w-1.5 shrink-0 cursor-col-resize bg-gray-200 transition-colors hover:bg-blue-300 dark:bg-white/[0.08] dark:hover:bg-blue-500/50',
    )
    expect(separator).not.toContain('hidden')
  })
})

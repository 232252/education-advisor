// =============================================================
// NotificationCenter — 通知中心组件测试
// 验证: 铃铛入口/未读角标/面板开关/通知列表/标记已读/清空/外部点击关闭
// =============================================================

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNotificationStore } from '../../../stores/notificationStore'
import { NotificationCenter } from '../NotificationCenter'

const navigate = vi.fn()

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => navigate }
})

function renderCenter() {
  return render(
    <MemoryRouter>
      <NotificationCenter />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  useNotificationStore.getState().clear()
  navigate.mockReset()
})

afterEach(() => cleanup())

describe('NotificationCenter — 铃铛入口', () => {
  it('默认渲染铃铛按钮,面板关闭', () => {
    renderCenter()
    expect(screen.getByRole('button', { name: '通知中心' })).toBeDefined()
    // 面板未打开 — 无"清空"按钮
    expect(screen.queryByText('清空')).toBeNull()
  })

  it('无未读时不显示角标', () => {
    renderCenter()
    const bell = screen.getByRole('button', { name: '通知中心' })
    expect(bell.querySelector('span')).toBeNull()
  })

  it('有未读时显示角标数字', () => {
    useNotificationStore.getState().push({ source: 'agent', level: 'info', title: 'a' })
    useNotificationStore.getState().push({ source: 'cron', level: 'info', title: 'b' })
    renderCenter()
    const bell = screen.getByRole('button', { name: '通知中心' })
    expect(bell.textContent).toBe('2')
  })

  it('未读超过 99 显示 99+', () => {
    const s = useNotificationStore.getState()
    for (let i = 0; i < 120; i++) s.push({ source: 'system', level: 'info', title: `n${i}` })
    renderCenter()
    const bell = screen.getByRole('button', { name: '通知中心' })
    expect(bell.textContent).toBe('99+')
  })
})

describe('NotificationCenter — 面板交互', () => {
  it('点击铃铛打开面板,显示空状态', async () => {
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    // 面板为懒挂载 chunk,findBy 等待其就绪
    expect(await screen.findByText('暂无通知')).toBeDefined()
  })

  it('面板显示通知标题与未读数', async () => {
    useNotificationStore
      .getState()
      .push({ source: 'agent', level: 'error', title: 'Agent 运行失败' })
    useNotificationStore
      .getState()
      .push({ source: 'cron', level: 'success', title: '飞书同步完成' })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    expect(await screen.findByText('Agent 运行失败')).toBeDefined()
    expect(screen.getByText('飞书同步完成')).toBeDefined()
    expect(screen.getByText(/2 条未读/)).toBeDefined()
  })

  it('面板 portal 到 document.body,避免被侧栏裁切', async () => {
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    const panel = await screen.findByTestId('notification-panel')
    expect(panel.parentElement).toBe(document.body)
    expect(panel.className).toContain('fixed')
  })

  it('点击通知标记已读,角标减少', async () => {
    useNotificationStore.getState().push({ source: 'agent', level: 'info', title: 'click me' })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    fireEvent.click(await screen.findByText('click me'))
    const items = useNotificationStore.getState().notifications
    expect(items[0].read).toBe(true)
    const bell = screen.getByRole('button', { name: '通知中心' })
    expect(bell.querySelector('span')).toBeNull()
  })

  it('点击带 target 的通知跳转并关闭面板', async () => {
    useNotificationStore.getState().push({
      source: 'cron',
      level: 'error',
      title: '任务失败',
      target: '/scheduler',
    })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    fireEvent.click(await screen.findByText('任务失败'))
    expect(navigate).toHaveBeenCalledWith('/scheduler')
    expect(screen.queryByText('任务失败')).toBeNull() // 面板已关闭
  })

  it('全部已读按钮清零未读数', async () => {
    const s = useNotificationStore.getState()
    s.push({ source: 'agent', level: 'info', title: 'a' })
    s.push({ source: 'cron', level: 'info', title: 'b' })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    fireEvent.click(await screen.findByText('全部已读'))
    expect(useNotificationStore.getState().notifications.every((n) => n.read)).toBe(true)
    const bell = screen.getByRole('button', { name: '通知中心' })
    expect(bell.querySelector('span')).toBeNull()
  })

  it('清空按钮移除全部通知', async () => {
    useNotificationStore.getState().push({ source: 'agent', level: 'info', title: 'a' })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    fireEvent.click(await screen.findByText('清空'))
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
    expect(screen.getByText('暂无通知')).toBeDefined()
  })

  it('单条删除按钮移除该通知', () => {
    useNotificationStore.getState().push({ source: 'agent', level: 'info', title: 'to delete' })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })

  it('点击面板外部关闭', () => {
    useNotificationStore.getState().push({ source: 'agent', level: 'info', title: 'x' })
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    expect(screen.getByText('x')).toBeDefined()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByText('x')).toBeNull() // 面板关闭后列表不再渲染
  })

  it('Escape 关闭面板', () => {
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    expect(screen.getByText('暂无通知')).toBeDefined()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText('暂无通知')).toBeNull()
  })
})

describe('NotificationCenter — 面板朝哪边开', () => {
  // 面板量的是铃铛外面那层容器(桌面侧栏底部 / 紧凑布局的顶栏)的位置
  const placeBell = (bottom: number) => {
    const bell = screen.getByRole('button', { name: '通知中心' }).parentElement as HTMLElement
    bell.getBoundingClientRect = () => ({ bottom, right: 240 }) as DOMRect
  }
  const openPanel = async () => {
    fireEvent.click(screen.getByRole('button', { name: '通知中心' }))
    return (await screen.findByTestId('notification-panel')) as HTMLElement
  }

  it('铃铛在上半屏(紧凑布局的顶栏): 从铃铛下面往下开 —— 往上开整块落到窗口外面, 只露最后一条的底边', async () => {
    renderCenter()
    // 铃铛离窗口顶 100px。不能让它停在 0: 贴着窗口顶与贴着铃铛下面算出来是同一个数, 分不出来
    placeBell(100)
    const panel = await openPanel()
    expect(panel.style.top).toBe('108px')
    expect(panel.style.bottom).toBe('')
    // 往下最多长到窗口底, 长出来的在列表里滚
    expect(panel.style.maxHeight).toBe(`${window.innerHeight - 100 - 16}px`)
    expect(panel.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex', 'flex-col']))
  })

  it('铃铛在下半屏(桌面侧栏底部): 面板往上开, 底边对着铃铛', async () => {
    renderCenter()
    placeBell(700)
    const panel = await openPanel()
    expect(panel.style.bottom).toBe(`${window.innerHeight - 700}px`)
    expect(panel.style.top).toBe('')
    expect(panel.style.maxHeight).toBe('692px')
  })
})

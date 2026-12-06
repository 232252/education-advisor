// =============================================================
// StudentsPage — 紧凑布局 (ADR 0015)
// 覆盖: 手机上列表是卡片不是表格; 点卡片整屏看档案 (列表让位), 返回键回到列表;
//       选择模式点卡片即勾选; 卡片「更多」走与桌面右键同一份菜单;
//       桌面 (非紧凑) 仍是表格 + 左右分栏
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EAAStudent } from '@shared/types'
import { MemoryRouter } from 'react-router-dom'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const mocks = vi.hoisted(() => ({
  listStudents: vi.fn(),
  deleteStudent: vi.fn(),
}))

const students: EAAStudent[] = [
  {
    entity_id: 's1',
    name: '张三',
    class_id: 'G7-1',
    score: 85,
    delta: 1.5,
    risk: '低',
    events_count: 3,
    groups: ['一组'],
    roles: ['班长'],
    status: 'Active',
  } as unknown as EAAStudent,
  {
    entity_id: 's2',
    name: '李四',
    class_id: '',
    score: 70,
    delta: -2,
    risk: '高',
    events_count: 8,
    groups: [],
    roles: [],
    status: 'Active',
  } as unknown as EAAStudent,
]

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    eaa: {
      listStudents: mocks.listStudents,
      deleteStudent: mocks.deleteStudent,
      exportFormats: async () => ({ success: false }),
      // 档案里的各个来源: 这里不关心内容, 回失败信封即可 (页面按「加载失败」处理)
      score: async () => ({ success: false }),
      history: async () => ({ success: false }),
      codes: async () => ({ success: false }),
    },
    class: { list: async () => ({ success: true, data: [] }) },
    profile: { get: async () => ({ success: false }) },
    academic: {
      getGrades: async () => ({ success: false }),
      listExams: async () => ({ success: false }),
      getConfig: async () => ({ success: false }),
    },
    agent: { list: async () => [] },
  }),
  errText: (e: unknown) => String(e),
  getErrorMessage: (r: { error?: string }) => r?.error ?? '',
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

import { ContextMenu } from '../../../../src/renderer/components/ContextMenu'
import { resetClassStoreForTest } from '../../../../src/renderer/stores/class/store'
import { resetStudentStoreForTest } from '../../../../src/renderer/stores/student/store'
import { StudentsPage } from '../../../../src/renderer/pages/Students/StudentsPage'

function renderPage() {
  return render(
    <MemoryRouter>
      <StudentsPage />
      <ContextMenu />
    </MemoryRouter>,
  )
}

async function waitForCards(): Promise<HTMLElement[]> {
  await waitFor(() => expect(screen.getByTestId('student-card-list')).toBeTruthy())
  return screen.getAllByTestId('student-card')
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listStudents.mockResolvedValue({ success: true, data: { students } })
  resetStudentStoreForTest()
  resetClassStoreForTest()
  // 档案里的图表 / 主题钩子会问 matchMedia; jsdom 没有, 按桌面答
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('StudentsPage 紧凑布局', () => {
  it('列表是一行一张的卡片, 没有表格; 卡片上有班级 / 分数 / 变化 / 风险', async () => {
    layout.compact = true
    renderPage()
    const cards = await waitForCards()
    expect(cards).toHaveLength(2)
    expect(document.querySelector('table')).toBeNull()
    // 列表按风险排序: 李四 (高) 在前
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['李四', '张三'])
    const zhang = cards[1]
    expect(zhang.textContent).toContain('G7-1')
    expect(zhang.textContent).toContain('一组')
    expect(zhang.textContent).toContain('班长')
    expect(cards[0].textContent).toContain('未分班')
  })

  it('点卡片整屏看档案 (列表让位), 返回键回到列表', async () => {
    layout.compact = true
    renderPage()
    await waitForCards()
    fireEvent.click(screen.getByRole('button', { name: '张三' }))
    const profile = screen.getByTestId('student-profile-pane')
    await waitFor(() => expect(within(profile).getByText('张三')).toBeTruthy())
    expect(screen.queryByTestId('student-list-pane')).toBeNull()
    expect(screen.queryByTestId('student-card-list')).toBeNull()
    fireEvent.click(within(profile).getByTestId('page-back'))
    await waitForCards()
    expect(screen.queryByTestId('student-profile-pane')).toBeNull()
  })

  it('卡片「更多」打开与桌面右键同一份菜单, 选「删除」派发 ctx-menu-action', async () => {
    layout.compact = true
    renderPage()
    const cards = await waitForCards()
    const got = vi.fn()
    document.addEventListener('ctx-menu-action', got)
    // 这一下点击不能冒泡成「打开档案」
    fireEvent.click(within(cards[1]).getByRole('button', { name: '更多操作' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['查看详情', '删除'])
    expect(screen.queryByTestId('student-profile-pane')).toBeNull()
    fireEvent.click(items[1])
    expect(got).toHaveBeenCalledTimes(1)
    expect((got.mock.calls[0][0] as CustomEvent).detail.action).toBe('delete')
    document.removeEventListener('ctx-menu-action', got)
  })

  it('选择模式: 点卡片即勾选, 不进档案', async () => {
    layout.compact = true
    renderPage()
    await waitForCards()
    fireEvent.click(screen.getByRole('button', { name: '选择' }))
    const card = screen.getAllByTestId('student-card')[1]
    const checkbox = within(card).getByRole('checkbox') as HTMLInputElement
    expect(checkbox.checked).toBe(false)
    fireEvent.click(within(card).getByText('张三'))
    expect(checkbox.checked).toBe(true)
    expect(screen.queryByTestId('student-profile-pane')).toBeNull()
  })
})

describe('StudentsPage 桌面布局不受影响', () => {
  it('仍是表格, 选了学生之后列表与档案左右并存', async () => {
    layout.compact = false
    renderPage()
    await waitFor(() => expect(document.querySelector('table')).toBeTruthy())
    expect(screen.queryByTestId('student-card-list')).toBeNull()
    fireEvent.click(screen.getByText('张三'))
    await waitFor(() => expect(screen.getByRole('tablist', { name: '学生档案' })).toBeTruthy())
    expect(document.querySelector('table')).toBeTruthy()
    expect(screen.queryByTestId('student-profile-pane')).toBeNull()
    expect(screen.queryByTestId('page-back')).toBeNull()
  })
})

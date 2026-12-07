// =============================================================
// 学业页 / 班级页 — 紧凑布局 (ADR 0015)
// 学业: 左侧学生栏收进「选择学生」抽屉, 选一个即关;
// 班级: 列表是卡片, 点卡片整屏看详情 (列表让位), 返回键回到列表;
// 桌面 (非紧凑) 原样 —— 学业页学生栏常驻左侧, 班级页是表格 + 左右分栏
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClassEntity, EAAStudent } from '@shared/types'
import { MemoryRouter } from 'react-router-dom'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const mocks = vi.hoisted(() => ({
  listStudents: vi.fn(),
  listClasses: vi.fn(),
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

const classEntity: ClassEntity = {
  id: 'c1',
  class_id: 'G7-1',
  name: '七年级1班',
  grade: '七年级',
  teacher: '王老师',
  archived: false,
  created_at: 0,
}

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    eaa: {
      listStudents: mocks.listStudents,
      // 这里的用例不关心档案 / 详情里的内容, 回失败信封即可 (页面按「加载失败」处理)
      score: async () => ({ success: false }),
      history: async () => ({ success: false }),
      codes: async () => ({ success: false }),
    },
    class: { list: mocks.listClasses },
    profile: { get: async () => ({ success: false }) },
    academic: {
      getGrades: async () => ({ success: false }),
      getClassGrades: async () => ({ success: false }),
      listExams: async () => ({ success: false }),
      getConfig: async () => ({ success: false }),
    },
    agent: { list: async () => [] },
  }),
  errText: (e: unknown) => String(e),
  getErrorMessage: (r: { error?: string }) => r?.error ?? '',
}))
vi.mock('../../../src/renderer/stores/toastStore', async () => (await import('../helpers/mock-toast')).mockToastStore)

import { AcademicsPage } from '../../../src/renderer/pages/Academics/AcademicsPage'
import { ClassesPage } from '../../../src/renderer/pages/Classes/ClassesPage'
import { resetClassStoreForTest } from '../../../src/renderer/stores/class/store'
import { resetStudentStoreForTest } from '../../../src/renderer/stores/student/store'

function renderPage(page: 'academics' | 'classes') {
  return render(
    <MemoryRouter initialEntries={['/classes']}>
      {page === 'academics' ? <AcademicsPage /> : <ClassesPage />}
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listStudents.mockResolvedValue({ success: true, data: { students } })
  mocks.listClasses.mockResolvedValue({ success: true, data: [classEntity] })
  resetStudentStoreForTest()
  resetClassStoreForTest()
  // 图表 / 主题钩子会问 matchMedia; jsdom 没有, 按桌面答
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

describe('AcademicsPage 紧凑布局', () => {
  it('学生栏收进抽屉: 页头按钮上是当前学生; 点开抽屉换一个, 选一个即关, 按钮跟着变', async () => {
    layout.compact = true
    renderPage('academics')
    const pick = await screen.findByTestId('academics-pick-student')
    // 页面默认选中第一个学生 (与桌面同一套默认值): 等默认值落定再操作, 不抢在那个 effect 之前
    await waitFor(() => expect(pick.textContent).toContain('张三'))
    // 抽屉没开的时候名单不在页面上: 另一个学生不出现
    expect(screen.queryByText('李四')).toBeNull()
    expect(screen.queryByTestId('academics-student-sheet')).toBeNull()

    fireEvent.click(pick)
    const sheet = screen.getByTestId('academics-student-sheet')
    const body = within(sheet).getByTestId('academics-student-list-sheet-body')
    expect(within(body).getByText('张三')).toBeTruthy()
    expect(within(body).getByText('李四')).toBeTruthy()

    fireEvent.click(within(body).getByText('李四'))
    expect(screen.queryByTestId('academics-student-sheet')).toBeNull()
    expect(screen.getByTestId('academics-pick-student').textContent).toBe('李四')
  })

  it('没有学生时, 空状态里也有「选择学生」入口', async () => {
    layout.compact = true
    mocks.listStudents.mockResolvedValue({ success: true, data: { students: [] } })
    renderPage('academics')
    fireEvent.click(await screen.findByTestId('academics-pick-student-empty'))
    expect(screen.getByTestId('academics-student-sheet')).toBeTruthy()
  })

  it('桌面布局: 没有「选择学生」按钮, 学生栏常驻左侧', async () => {
    layout.compact = false
    renderPage('academics')
    expect(await screen.findByText('张三')).toBeTruthy()
    expect(screen.queryByTestId('academics-pick-student')).toBeNull()
    expect(screen.queryByTestId('academics-student-sheet')).toBeNull()
  })
})

describe('ClassesPage 紧凑布局', () => {
  it('列表是一行一张的卡片, 没有表格', async () => {
    layout.compact = true
    renderPage('classes')
    const cards = await screen.findAllByTestId('class-card')
    expect(cards).toHaveLength(1)
    expect(cards[0].textContent).toContain('七年级1班')
    expect(document.querySelector('table')).toBeNull()
  })

  it('点卡片整屏看详情 (列表让位), 返回键回到列表', async () => {
    layout.compact = true
    renderPage('classes')
    fireEvent.click(await screen.findByRole('button', { name: '七年级1班' }))
    const profile = screen.getByTestId('class-profile-pane')
    await waitFor(() => expect(within(profile).getByRole('tablist', { name: '七年级1班' })).toBeTruthy())
    expect(within(profile).getByTestId('page-back')).toBeTruthy()
    expect(screen.queryByTestId('class-list-pane')).toBeNull()
    fireEvent.click(within(profile).getByTestId('page-back'))
    await screen.findByTestId('class-card')
    expect(screen.queryByTestId('class-profile-pane')).toBeNull()
  })

  it('桌面布局: 仍是表格, 选了班级之后列表与详情左右并存, 没有返回键', async () => {
    layout.compact = false
    renderPage('classes')
    await waitFor(() => expect(document.querySelector('table')).toBeTruthy())
    expect(screen.queryByTestId('class-card-list')).toBeNull()
    fireEvent.click(screen.getByText('七年级1班'))
    await screen.findByRole('tablist', { name: '七年级1班' })
    expect(document.querySelector('table')).toBeTruthy()
    expect(screen.queryByTestId('class-profile-pane')).toBeNull()
    expect(screen.queryByTestId('page-back')).toBeNull()
  })
})

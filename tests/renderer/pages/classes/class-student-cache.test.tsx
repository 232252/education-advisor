// =============================================================
// 班级页学生缓存协同 — 转班/调班写后必须使学生共享缓存失效
//
// 复现: 共享 student store 有 3s TTL。班级页挂载拉过学生后,
// 3s 内转班/调班成功 → onRefresh(loadClasses) 的学生 fetch 非强制
// 命中旧缓存 → 人数统计/名单仍是旧班级归属。与已修的班级缓存
// 缺陷(class-form-cache)同型: 写后 invalidate,下一处读取重拉。
// =============================================================

import type { ClassEntity } from '@shared/types'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeStudent } from '../../__fixtures__/make'

const mocks = vi.hoisted(() => ({
  classList: vi.fn(),
  listStudents: vi.fn(),
  assign: vi.fn(),
  onAssignProgress: vi.fn(() => () => {}),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    class: { list: mocks.classList, assign: mocks.assign, onAssignProgress: mocks.onAssignProgress },
    eaa: { listStudents: mocks.listStudents },
  }),
  errText: (e: unknown) => String(e),
  getErrorMessage: (r: { error?: string }) => r?.error ?? '',
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { AssignTab } from '../../../../src/renderer/pages/Classes/components/AssignTab'
import { StudentsTab } from '../../../../src/renderer/pages/Classes/components/StudentsTab'
import { useClassesData } from '../../../../src/renderer/pages/Classes/hooks/useClassesData'
import { resetClassStoreForTest, useClassStore } from '../../../../src/renderer/stores/class/store'
import {
  resetStudentStoreForTest,
  useStudentStore,
} from '../../../../src/renderer/stores/student/store'

const student = makeStudent({ name: '张三', entity_id: 'e1', class_id: 'G7-1' })
const otherClass: ClassEntity = {
  id: 'c2',
  class_id: 'G7-2',
  name: '七年级2班',
  archived: false,
  created_at: 0,
} as ClassEntity

beforeEach(() => {
  vi.clearAllMocks()
  resetClassStoreForTest()
  resetStudentStoreForTest()
  mocks.classList.mockResolvedValue({ success: true, data: [] })
  mocks.listStudents.mockResolvedValue({ success: true, data: { students: [student] } })
  mocks.assign.mockResolvedValue({ success: true, assigned: 1, failed: [] })
  mocks.onAssignProgress.mockImplementation(() => () => {})
})

afterEach(() => {
  cleanup()
})

describe('useClassesData — 写后重载', () => {
  it('loadClasses 在缓存新鲜时仍重拉学生(转班后人数统计不得用旧数据)', async () => {
    const { result } = renderHook(() => useClassesData())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(mocks.listStudents).toHaveBeenCalledTimes(1)
    await result.current.loadClasses()
    expect(mocks.listStudents).toHaveBeenCalledTimes(2)
  })
})

describe('StudentsTab — 转班写后失效', () => {
  it('转班成功 → student store TTL 归零', async () => {
    // 模拟「刚拉取过、缓存新鲜」(TTL 内)
    useStudentStore.setState({ items: [student], lastFetchedAt: Date.now(), settled: true })
    render(
      <MemoryRouter>
        <StudentsTab students={[student]} otherClasses={[otherClass]} onRefresh={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'G7-2' } })
    fireEvent.click(screen.getByRole('button', { name: /转班/ }))
    await waitFor(() => expect(mocks.assign).toHaveBeenCalled())
    await waitFor(() => expect(useStudentStore.getState().lastFetchedAt).toBe(0))
  })

  it('转班失败 → 不失效缓存(保留旧数据)', async () => {
    mocks.assign.mockResolvedValue({ success: false, failed: ['张三'] })
    useStudentStore.setState({ items: [student], lastFetchedAt: Date.now(), settled: true })
    const before = useStudentStore.getState().lastFetchedAt
    render(
      <MemoryRouter>
        <StudentsTab students={[student]} otherClasses={[otherClass]} onRefresh={vi.fn()} />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'G7-2' } })
    fireEvent.click(screen.getByRole('button', { name: /转班/ }))
    await waitFor(() => expect(mocks.assign).toHaveBeenCalled())
    expect(useStudentStore.getState().lastFetchedAt).toBe(before)
  })
})

describe('AssignTab — 调班写后失效', () => {
  it('批量分入成功 → student store TTL 归零', async () => {
    useStudentStore.setState({ items: [student], lastFetchedAt: Date.now(), settled: true })
    render(
      <MemoryRouter>
        <AssignTab
          classEntity={{ ...otherClass, class_id: 'G7-1' } as ClassEntity}
          assignable={[student]}
          onRefresh={vi.fn()}
        />
      </MemoryRouter>,
    )
    // 两个 checkbox: 全选 + 名单行;点名单行(含学生姓名)那个
    fireEvent.click(screen.getAllByRole('checkbox')[1])
    fireEvent.click(screen.getByRole('button', { name: /分入选中学生/ }))
    await waitFor(() => expect(mocks.assign).toHaveBeenCalled())
    await waitFor(() => expect(useStudentStore.getState().lastFetchedAt).toBe(0))
  })
})
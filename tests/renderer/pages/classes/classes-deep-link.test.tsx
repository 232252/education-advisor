// =============================================================
// batch 262 — 班级页的 class_id 跳转:列表成功拿到之前不消费参数
// 覆盖: useClassesData 的 ready(班级列表成功拿到过才为真)/
//       ClassesPage 把跳转交给共用的 useLocateTarget(源码级接线:
//       整页渲染代价高,与 load-failed-banner-wiring 同一做法)
// =============================================================

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClassEntity } from '@shared/types'

const mocks = vi.hoisted(() => ({
  classList: vi.fn(),
  listStudents: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    class: { list: mocks.classList },
    eaa: { listStudents: mocks.listStudents },
  }),
  errText: (e: unknown) => String(e),
  getErrorMessage: (r: { error?: string }) => r?.error ?? '',
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { useClassesData } from '../../../../src/renderer/pages/Classes/hooks/useClassesData'
import { resetClassStoreForTest } from '../../../../src/renderer/stores/class/store'
import { resetStudentStoreForTest } from '../../../../src/renderer/stores/student/store'

const g71 = { id: '1', class_id: 'G7-1', name: '七年级1班', archived: false, created_at: 0 } as ClassEntity

beforeEach(() => {
  vi.clearAllMocks()
  resetClassStoreForTest()
  resetStudentStoreForTest()
  mocks.listStudents.mockResolvedValue({ success: true, data: { students: [] } })
  mocks.classList.mockResolvedValue({ success: true, data: [g71] })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('useClassesData — ready(班级列表成功拿到过)', () => {
  it('拉取成功后为真', async () => {
    const { result } = renderHook(() => useClassesData())
    expect(result.current.ready).toBe(false)
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.ready).toBe(true)
  })

  it('回失败信封:loading 复位、ready 仍是假;下一次成功后才是真', async () => {
    mocks.classList.mockResolvedValueOnce({ success: false, error: 'db locked' })
    const { result } = renderHook(() => useClassesData())
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.ready).toBe(false)

    await result.current.loadClasses()
    expect(result.current.ready).toBe(true)
  })

  it('抛错:ready 仍是假', async () => {
    mocks.classList.mockRejectedValue(new Error('ipc down'))
    const { result } = renderHook(() => useClassesData())
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.ready).toBe(false)
    expect(result.current.classes).toEqual([])
  })
})

describe('ClassesPage — class_id 跳转的接线', () => {
  const src = readFileSync(
    path.join(__dirname, '../../../../src/renderer/pages/Classes/ClassesPage.tsx'),
    'utf8',
  )

  it('跳转交给 useLocateTarget:参数名、ready、匹配规则、找到后打开详情', () => {
    expect(src).toContain("param: 'class_id'")
    expect(src).toMatch(/loading,\s*ready,\s*items: classes,/)
    expect(src).toContain('match: (cls, targetId) => cls.class_id === targetId || cls.id === targetId')
    expect(src).toMatch(/onLocate: \(cls\) => setSelectedClass\(cls\)/)
  })

  it('页面里不再自己读查询参数(三份拷贝收成一处)', () => {
    expect(src).not.toContain('useSearchParams')
    expect(src).not.toContain("searchParams.get('class_id')")
  })
})

// =============================================================
// useStudentList — 学生列表数据加载域 hook 测试
// 覆盖: 加载学生/班级、Deleted 过滤、导出格式 fallback、
//       refreshStudents、archived 派生集合、entity_id 自动选中
// 需要 MemoryRouter 提供 useSearchParams 上下文
// =============================================================

import type { ReactNode } from 'react'
import { setWindowApi, clearWindowApi } from '../../helpers/window-api'
import { toastMocks } from '../../helpers/mock-toast'
import { act } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClassEntity, EAAStudent } from '@shared/types'
import { useStudentList } from '../../../../src/renderer/pages/Students/hooks/useStudentList'
import { resetClassStoreForTest } from '../../../../src/renderer/stores/class/store'
import { resetStudentStoreForTest } from '../../../../src/renderer/stores/student/store'
import { makeStudent as makeStudentBase } from '../../__fixtures__/make'

// ---------- toast mock ----------

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

// ---------- window.api mock ----------

const apiMocks = vi.hoisted(() => ({
  listStudents: vi.fn(),
  exportFormats: vi.fn(),
  invalidateCache: vi.fn(),
  classList: vi.fn(),
}))

function installApi() {
  ;setWindowApi({
    eaa: {
      listStudents: apiMocks.listStudents,
      exportFormats: apiMocks.exportFormats,
      invalidateCache: apiMocks.invalidateCache,
    },
    class: { list: apiMocks.classList },
  })
}

// ---------- 测试数据(工厂单一来源: tests/renderer/__fixtures__/make) ----------

// 本文件历史默认 name/entity_id 为 学生/e0 且必填 overrides,用适配器保持原值
const makeStudent = (overrides: Partial<EAAStudent>): EAAStudent =>
  makeStudentBase({ name: '学生', entity_id: 'e0', ...overrides })

const s1 = makeStudent({ name: '甲', entity_id: 'e1', class_id: 'G7-1' })
const s2 = makeStudent({ name: '乙', entity_id: 'e2', status: 'Deleted' })
const s3 = makeStudent({ name: '丙', entity_id: 'e3', class_id: 'G8-1' })

const classEntities: ClassEntity[] = [
  { id: '1', class_id: 'G7-1', name: '七年级1班', archived: false, created_at: 0 },
  { id: '2', class_id: 'G8-1', name: '八年级1班', archived: true, created_at: 0 },
]

function createWrapper(initialEntries: string[]) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <MemoryRouter initialEntries={initialEntries}>{children}</MemoryRouter>
  }
}

function setup(initialEntries: string[] = ['/']) {
  const setSelectedStudent = vi.fn()
  const utils = renderHook(
    () => {
      // batch262: 顺带把当前的查询串交出来 —— 跳转参数有没有被清掉,从这里看
      const [searchParams] = useSearchParams()
      return { ...useStudentList(setSelectedStudent), query: searchParams.toString() }
    },
    { wrapper: createWrapper(initialEntries) },
  )
  return { ...utils, setSelectedStudent }
}

describe('useStudentList', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    installApi()
    // M20: 学生/班级数据在共享 store(模块级单例),用例间必须重置,
    // 否则上一用例的 TTL 缓存会让下一用例跳过 fetch
    resetStudentStoreForTest()
    resetClassStoreForTest()
    apiMocks.listStudents.mockResolvedValue({
      success: true,
      data: { students: [s1, s2, s3], total: 3 },
    })
    apiMocks.classList.mockResolvedValue({ success: true, data: classEntities })
    apiMocks.exportFormats.mockResolvedValue(['csv', 'jsonl', 'html'])
    apiMocks.invalidateCache.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    clearWindowApi()
  })

  it('初始 loading=true, 挂载后自动加载学生与班级', async () => {
    const { result } = setup()
    expect(result.current.loading).toBe(true)

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(apiMocks.listStudents).toHaveBeenCalledTimes(1)
    expect(apiMocks.classList).toHaveBeenCalledTimes(1)
  })

  it('加载结果过滤已删除(Deleted)学生', async () => {
    const { result } = setup()
    await waitFor(() => {
      expect(result.current.students).toHaveLength(2)
    })
    expect(result.current.students.map((s) => s.name)).toEqual(['甲', '丙'])
  })

  it('listStudents 抛错: toast.error 且 students 为空', async () => {
    apiMocks.listStudents.mockRejectedValue(new Error('ipc down'))
    const { result } = setup()

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.students).toEqual([])
    expect(toastMocks.error).toHaveBeenCalledTimes(1)
  })

  it('导出格式: 从 EAA 动态获取', async () => {
    apiMocks.exportFormats.mockResolvedValue(['csv', 'json', 'html'])
    const { result } = setup()
    await waitFor(() => {
      expect(result.current.exportFormats).toEqual(['csv', 'json', 'html'])
    })
  })

  it('导出格式: 获取失败时回退内置列表', async () => {
    apiMocks.exportFormats.mockRejectedValue(new Error('no eaa'))
    const { result } = setup()
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.exportFormats).toEqual(['csv', 'jsonl', 'html'])
  })

  it('导出格式: 空数组同样回退内置列表', async () => {
    apiMocks.exportFormats.mockResolvedValue([])
    const { result } = setup()
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })
    expect(result.current.exportFormats).toEqual(['csv', 'jsonl', 'html'])
  })

  it('派生数据: archivedClassIds / classIdToName / activeClassList', async () => {
    const { result } = setup()
    await waitFor(() => {
      expect(result.current.classList).toHaveLength(2)
    })
    expect(result.current.archivedClassIds).toEqual(new Set(['G8-1']))
    expect(result.current.classIdToName).toEqual({
      'G7-1': '七年级1班',
      'G8-1': '八年级1班',
    })
    expect(result.current.activeClassList.map((c) => c.class_id)).toEqual(['G7-1'])
  })

  it('refreshStudents: 先清缓存再重新加载', async () => {
    const { result } = setup()
    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    await act(async () => {
      await result.current.refreshStudents()
    })

    expect(apiMocks.invalidateCache).toHaveBeenCalledTimes(1)
    expect(apiMocks.listStudents).toHaveBeenCalledTimes(2)
  })

  describe('entity_id 自动选中(Dashboard 排行榜跳转)', () => {
    it('命中学生: 自动选中并只触发一次', async () => {
      const { result, setSelectedStudent } = setup(['/?entity_id=e1'])
      await waitFor(() => {
        expect(setSelectedStudent).toHaveBeenCalledTimes(1)
      })
      expect(setSelectedStudent).toHaveBeenCalledWith(s1)
      expect(result.current.students).toHaveLength(2)
    })

    it('带 tab=ai: 选中学生并回传定位 Tab', async () => {
      const onLocateTab = vi.fn()
      const setSelectedStudent = vi.fn()
      renderHook(() => useStudentList(setSelectedStudent, onLocateTab), {
        wrapper: createWrapper(['/?entity_id=e1&tab=ai']),
      })
      await waitFor(() => {
        expect(setSelectedStudent).toHaveBeenCalledWith(s1)
      })
      expect(onLocateTab).toHaveBeenCalledWith('ai')
    })

    it('非法 tab 回传 null，仍选中学生', async () => {
      const onLocateTab = vi.fn()
      const setSelectedStudent = vi.fn()
      renderHook(() => useStudentList(setSelectedStudent, onLocateTab), {
        wrapper: createWrapper(['/?entity_id=e1&tab=not-a-tab']),
      })
      await waitFor(() => {
        expect(setSelectedStudent).toHaveBeenCalledWith(s1)
      })
      expect(onLocateTab).toHaveBeenCalledWith(null)
    })

    it('entity_id 不存在: toast.warning 提示', async () => {
      const { setSelectedStudent } = setup(['/?entity_id=e-unknown'])
      await waitFor(() => {
        expect(toastMocks.warning).toHaveBeenCalledTimes(1)
      })
      expect(toastMocks.warning.mock.calls[0][0]).toContain('e-unknown')
      expect(setSelectedStudent).not.toHaveBeenCalled()
    })

    it('学生列表为空: toast.warning 提示且不选中', async () => {
      apiMocks.listStudents.mockResolvedValue({
        success: true,
        data: { students: [], total: 0 },
      })
      const { setSelectedStudent } = setup(['/?entity_id=e1'])

      await waitFor(() => {
        expect(toastMocks.warning).toHaveBeenCalledTimes(1)
      })
      expect(toastMocks.warning.mock.calls[0][0]).toContain('学生列表为空')
      expect(setSelectedStudent).not.toHaveBeenCalled()
    })

    it('无 entity_id 参数: 不触发选中逻辑', async () => {
      const { setSelectedStudent } = setup(['/'])
      await waitFor(() => {
        expect(setSelectedStudent).not.toHaveBeenCalled()
      })
      expect(toastMocks.warning).not.toHaveBeenCalled()
    })

    // batch262: 首次拉取失败后的空列表,与「真的没有学生」长得一样 ——
    // 原 effect 这时也提示「学生列表为空」并把参数清掉,刷新成功后不会再选中。
    it('首次拉取回失败信封: 不说「学生列表为空」、参数留着; 刷新成功后选中', async () => {
      apiMocks.listStudents.mockResolvedValueOnce({ success: false, error: 'db locked' })
      const { result, setSelectedStudent } = setup(['/?entity_id=e1'])
      await waitFor(() => {
        expect(result.current.loading).toBe(false)
      })
      await act(async () => {})
      expect(toastMocks.warning).not.toHaveBeenCalled()
      expect(result.current.query).toBe('entity_id=e1')
      expect(setSelectedStudent).not.toHaveBeenCalled()

      await act(async () => {
        await result.current.loadStudents()
      })
      await waitFor(() => {
        expect(setSelectedStudent).toHaveBeenCalledWith(s1)
      })
      expect(result.current.query).toBe('')
    })

    it('首次拉取抛错: 只报加载失败, 不说「学生列表为空」; 刷新成功后选中', async () => {
      apiMocks.listStudents.mockRejectedValueOnce(new Error('ipc down'))
      const { result, setSelectedStudent } = setup(['/?entity_id=e1'])
      await waitFor(() => {
        expect(result.current.loading).toBe(false)
      })
      await act(async () => {})
      expect(toastMocks.error).toHaveBeenCalledTimes(1)
      expect(toastMocks.warning).not.toHaveBeenCalled()
      expect(result.current.query).toBe('entity_id=e1')

      await act(async () => {
        await result.current.loadStudents()
      })
      await waitFor(() => {
        expect(setSelectedStudent).toHaveBeenCalledWith(s1)
      })
      expect(result.current.query).toBe('')
    })
  })
})
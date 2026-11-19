// batch 135 — LogSection 防抖搜索缺代际守卫
// debouncedRunSearch 异步结果直接 setLogContent,不查 fileReqRef;
// 级别切换与文件点击都有 reqId 守卫,搜索路径漏网。输入搜索词后 300ms 内
// 切换文件,旧文件慢搜索晚到覆盖新内容(串台)。

import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  filter: vi.fn(),
  search: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    log: {
      list: mocks.list,
      read: mocks.read,
      filter: mocks.filter,
      search: mocks.search,
      exportWithDialog: vi.fn(),
      clear: vi.fn(),
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { LogSection } from '../../../../src/renderer/pages/Settings/sections/LogSection'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue([
    { stream: 'main', date: '2026-01-01', name: 'A.log', sizeBytes: 10 },
    { stream: 'main', date: '2026-01-02', name: 'B.log', sizeBytes: 10 },
  ])
})

describe('LogSection — 搜索代际守卫', () => {
  it('旧文件慢搜索晚到不覆盖新选中文件内容(缺陷形态: 串台)', async () => {
    vi.useFakeTimers()
    try {
      const slowSearch = deferred<string>()
      mocks.search.mockImplementationOnce(() => slowSearch.promise) // A 的防抖搜索慢
      // 搜索词非空时 B 点击也走 search 路径 — 第二次调用立即返回
      mocks.search.mockResolvedValueOnce('B的内容')

      render(
        <MemoryRouter>
          <LogSection />
        </MemoryRouter>,
      )
      fireEvent.click(screen.getByText('日志查看'))
      await flush()
      fireEvent.click(screen.getByText('刷新列表'))
      await flush()

      // 选中 A
      fireEvent.click(screen.getByText(/2026-01-01/))
      await flush()
      // 输入搜索词(防抖 300ms 后发起 A 的搜索,挂起)
      fireEvent.change(screen.getByPlaceholderText('搜索日志内容...'), {
        target: { value: '关键字' },
      })
      await act(async () => {
        vi.advanceTimersByTime(350)
        await flush()
      })
      expect(mocks.search).toHaveBeenCalledTimes(1)

      // 切换到 B(读取立即返回)
      fireEvent.click(screen.getByText(/2026-01-02/))
      await flush()
      expect(screen.getByText('B的内容')).toBeTruthy()

      // A 的搜索此刻才返回
      await act(async () => {
        slowSearch.resolve('A的搜索结果')
        await flush()
      })

      // 旧 A 搜索结果不得覆盖当前选中的 B
      expect(screen.queryByText('A的搜索结果')).toBeNull()
      expect(screen.getByText('B的内容')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})
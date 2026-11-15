// =============================================================
// batch 46 — LogSection 级别切换须有错误处理
// 级别 select onChange 裸 await 无 try/catch: IPC reject 成
// unhandled rejection,教师无任何提示。契约: 失败给 toast,
// 且晚到的旧级别响应不得覆盖新内容(代际守卫)。
// =============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  filter: vi.fn(),
  search: vi.fn(),
  toastError: vi.fn(),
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
  toast: { error: mocks.toastError, success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { LogSection } from '../../../../src/renderer/pages/Settings/sections/LogSection'

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue([
    { stream: 'main', date: '2026-01-01', name: 'A.log', sizeBytes: 10 },
  ])
  mocks.read.mockResolvedValue('日志内容A')
})

describe('LogSection — 级别切换错误处理', () => {
  it('级别过滤 IPC 失败时给出错误提示而非未处理拒绝', async () => {
    render(
      <MemoryRouter>
        <LogSection />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('日志查看'))
    await flush()
    fireEvent.click(screen.getByText('刷新列表'))
    await flush()
    fireEvent.click(screen.getByText(/2026-01-01/))
    await flush()
    expect(screen.getByText('日志内容A')).toBeTruthy()

    // 级别过滤读取失败
    mocks.filter.mockRejectedValueOnce(new Error('ipc broken'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'error' } })
    await flush()

    // 契约: 有错误提示,原内容不被清空
    expect(mocks.toastError).toHaveBeenCalled()
    expect(screen.getByText('日志内容A')).toBeTruthy()
  })
})
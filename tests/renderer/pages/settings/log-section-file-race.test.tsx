// =============================================================
// batch 42 — LogSection 文件按钮加载须有代际守卫
// 文件按钮 await 无代际守卫:点 A(慢)再点 B(快),A 内容晚到覆盖 B
// 而高亮在 B。契约: 仅最新选中文件的读取结果可写 logContent。
// =============================================================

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

describe('LogSection — 文件加载代际守卫', () => {
  it('慢速旧文件读取晚到不覆盖新选中文件内容', async () => {
    const slowA = deferred<string>()
    mocks.read.mockImplementationOnce(() => slowA.promise) // A 慢
    mocks.read.mockResolvedValueOnce('B的内容') // B 快

    render(
      <MemoryRouter>
        <LogSection />
      </MemoryRouter>,
    )
    // Section 默认折叠,先点开标题渲染内容
    fireEvent.click(screen.getByText('日志查看'))
    await flush()
    fireEvent.click(screen.getByText('刷新列表'))
    await flush()

    // 点 A(读取挂起) — 按钮文本为 stream/date,用日期定位
    fireEvent.click(screen.getByText(/2026-01-01/))
    await flush()
    // 再点 B(读取立即返回)
    fireEvent.click(screen.getByText(/2026-01-02/))
    await flush()
    expect(screen.getByText('B的内容')).toBeTruthy()

    // A 的读取此刻才返回
    await act(async () => {
      slowA.resolve('A的内容')
      await flush()
    })

    // 旧 A 内容不得覆盖当前选中的 B
    expect(screen.queryByText('A的内容')).toBeNull()
    expect(screen.getByText('B的内容')).toBeTruthy()
  })
})
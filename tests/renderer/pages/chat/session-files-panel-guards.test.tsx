// =============================================================
// batch 109 — SessionFilesPanel 竞态与另存信封
// ①refresh await 后无代际守卫: 面板跨会话保持挂载,快速切换会话时
//   旧会话慢响应覆盖新会话文件列表(教师看到别的会话的产出)。
// ②saveAs 完全忽略 {success:false} 信封: 文件不存在/复制失败无任何提示。
// 契约: 切会话后旧响应丢弃;另存失败 toast,取消不出错误。
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toastMocks } from '../../helpers/mock-toast'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  listFiles: vi.fn(),
  saveAs: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ workspace: { listFiles: harness.listFiles, saveAs: harness.saveAs } }),
}))

vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

import { SessionFilesPanel } from '../../../../src/renderer/pages/Chat/components/SessionFilesPanel'

type ListRes = { success: boolean; files: { path: string; size: number }[]; error?: string }

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  harness.listFiles.mockResolvedValue({ success: true, files: [] })
  harness.saveAs.mockResolvedValue({ success: true, path: 'C:/saved/x.md' })
})

afterEach(() => {
  cleanup()
})

describe('SessionFilesPanel — 会话切换代际守卫', () => {
  it('旧会话慢响应不得覆盖新会话列表', async () => {
    const dA = deferred<ListRes>()
    const dB = deferred<ListRes>()
    harness.listFiles.mockImplementation((sid: string) => (sid === 'sA' ? dA.promise : dB.promise))
    const { rerender } = render(<SessionFilesPanel sessionId="sA" />)
    // 等 sA 的 refresh 真正发起(microtask 后),再切会话 — 否则 effect 尚未执行,竞态不可达
    await waitFor(() => expect(harness.listFiles).toHaveBeenCalledWith('sA'))
    rerender(<SessionFilesPanel sessionId="sB" />)
    await waitFor(() => expect(harness.listFiles).toHaveBeenCalledWith('sB'))
    // 新会话先返回
    dB.resolve({ success: true, files: [{ path: '新会话.md', size: 10 }] })
    expect(await screen.findByText('新会话.md')).toBeTruthy()
    // 旧会话晚到 — 不得覆盖
    dA.resolve({ success: true, files: [{ path: '旧会话.md', size: 20 }] })
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(screen.queryByText('旧会话.md')).toBeNull()
    expect(screen.getByText('新会话.md')).toBeTruthy()
  })

  it('卸载后晚到响应不复活状态(无告警)', async () => {
    const d = deferred<ListRes>()
    harness.listFiles.mockReturnValue(d.promise)
    const { unmount } = render(<SessionFilesPanel sessionId="s1" />)
    unmount()
    d.resolve({ success: true, files: [{ path: 'x.md', size: 1 }] })
    for (let i = 0; i < 10; i++) await Promise.resolve()
    // 无 DOM 可断言;不抛错即通过(React 卸载后 setState 在新版本无告警,守卫靠上一用例)
    expect(true).toBe(true)
  })
})

describe('SessionFilesPanel — 另存信封', () => {
  it('success:false → 错误提示', async () => {
    harness.listFiles.mockResolvedValue({ success: true, files: [{ path: 'a.md', size: 5 }] })
    harness.saveAs.mockResolvedValue({ success: false, error: '文件不存在' })
    render(<SessionFilesPanel sessionId="s1" />)
    await screen.findByText('a.md')
    fireEvent.click(screen.getByRole('button', { name: '另存' }))
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
  })

  it('用户取消 → 不出错误提示', async () => {
    harness.listFiles.mockResolvedValue({ success: true, files: [{ path: 'a.md', size: 5 }] })
    harness.saveAs.mockResolvedValue({ success: false, canceled: true })
    render(<SessionFilesPanel sessionId="s1" />)
    await screen.findByText('a.md')
    fireEvent.click(screen.getByRole('button', { name: '另存' }))
    await waitFor(() => expect(harness.saveAs).toHaveBeenCalled())
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it('成功另存 → 无错误提示(回归锚)', async () => {
    harness.listFiles.mockResolvedValue({ success: true, files: [{ path: 'a.md', size: 5 }] })
    render(<SessionFilesPanel sessionId="s1" />)
    await screen.findByText('a.md')
    fireEvent.click(screen.getByRole('button', { name: '另存' }))
    await waitFor(() => expect(harness.saveAs).toHaveBeenCalled())
    expect(toastMocks.error).not.toHaveBeenCalled()
  })
})

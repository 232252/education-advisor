// =============================================================
// batch 257 — 删除班级:确认后确认框立即关闭,不等 IPC 与刷新
//
// 缺陷形态:useClassActions.runClassAction 把 close() 放在 finally —— 删除请求发出去、列表刷新完,
// 确认框才关。这几秒里框还开着:再按一次 Enter(或按住不放的自动重复)、再点一下「删除」,
// 同一个删除请求再发一次。确认框共用件的防重入(batch257)要求回调把 promise 交回去;
// 这里两头都做:先关框,并把 promise 交回去。
// 契约:
//   - onConfirm 一调,confirmState.open 立即为 false(IPC 还没回);
//   - onConfirm 返回 promise(落定 = 动作 + 刷新都做完);
//   - 存档 / 恢复 / 删除三个入口都如此。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toastMocks } from '../../helpers/mock-toast'

const mocks = vi.hoisted(() => ({
  archive: vi.fn(),
  restore: vi.fn(),
  remove: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    class: { archive: mocks.archive, restore: mocks.restore, delete: mocks.remove },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () =>
  (await import('../../helpers/mock-toast')).mockToastStore,
)
vi.mock('../../../../src/renderer/stores/class/store', () => ({ invalidateClassCache: mocks.invalidate }))

import { useClassActions } from '../../../../src/renderer/pages/Classes/hooks/useClassActions'

const cls = { id: 'c1', class_id: 'G7-1', name: '一班', status: 'Active' } as never

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
})

const cases = [
  { name: '删除', entry: 'handleDelete', ipc: 'remove' },
  { name: '存档', entry: 'handleArchive', ipc: 'archive' },
  { name: '恢复', entry: 'handleRestore', ipc: 'restore' },
] as const

describe('useClassActions — 确认后确认框立即关闭', () => {
  for (const { name, entry, ipc } of cases) {
    it(`${name}:确认框在 IPC 回来之前就关了;onConfirm 返回 promise,落定时刷新已做完`, async () => {
      const pending = deferred<{ success: boolean }>()
      mocks[ipc].mockReturnValue(pending.promise)
      const reload = vi.fn(async () => {})
      const { result } = renderHook(() => useClassActions({}, reload))

      act(() => {
        result.current[entry](cls)
      })
      expect(result.current.confirmState.open).toBe(true)

      let confirmed: unknown
      await act(async () => {
        confirmed = result.current.confirmState.onConfirm()
      })
      // IPC 还没回:框已经关了,请求只发了一次
      expect(result.current.confirmState.open).toBe(false)
      expect(mocks[ipc]).toHaveBeenCalledTimes(1)
      expect(confirmed).toBeInstanceOf(Promise)
      expect(reload).not.toHaveBeenCalled()

      await act(async () => {
        pending.resolve({ success: true })
        await confirmed
      })
      expect(reload).toHaveBeenCalledTimes(1)
      expect(mocks.invalidate).toHaveBeenCalledTimes(1)
      expect(toastMocks.error).not.toHaveBeenCalled()
      // 关框只在最前面做了一次,不在 finally 里再关(关掉后不得改动 message)
      expect(result.current.confirmState.open).toBe(false)
    })
  }

  it('删除失败:框同样已关,报错 toast', async () => {
    mocks.remove.mockResolvedValue({ success: false, error: '有学生,不能删' })
    const reload = vi.fn(async () => {})
    const { result } = renderHook(() => useClassActions({}, reload))
    act(() => {
      result.current.handleDelete(cls)
    })
    await act(async () => {
      await result.current.confirmState.onConfirm()
    })
    expect(result.current.confirmState.open).toBe(false)
    expect(toastMocks.error).toHaveBeenCalledWith('有学生,不能删')
    expect(reload).not.toHaveBeenCalled()
  })
})

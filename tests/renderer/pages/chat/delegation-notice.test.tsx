// =============================================================
// 第 4 批(ADR 0023) — 对话页的委托提示:本次对话里哪些事不再逐次确认,以及「收回」
//
// 契约:有委托才显示(没有委托时对话页不多出任何东西);换对话按新的会话号重新列出、
// 不残留上一个对话的;教师在确认框上点了「也交给你」之后马上出现;收回之后消失。
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DelegableConfirmKind } from '../../../../src/shared/api/teacher-confirm'
import { notifyTeacherConfirmChanged } from '../../../../src/renderer/lib/teacher-confirm-events'
import { DelegationNotice } from '../../../../src/renderer/pages/Chat/components/DelegationNotice'

const api = vi.hoisted(() => ({
  listDelegations: vi.fn(),
  revokeDelegation: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ teacherConfirm: api }),
  errText: (e: unknown) => String(e),
}))

const NOTICE = 'chat-delegation-notice'
const listed = (...kinds: DelegableConfirmKind[]) => ({ success: true, kinds })

beforeEach(() => {
  vi.clearAllMocks()
  api.listDelegations.mockResolvedValue(listed())
  api.revokeDelegation.mockResolvedValue({ success: true, data: 1 })
})
afterEach(cleanup)

describe('DelegationNotice', () => {
  it('这个对话没有委托:什么都不显示,也不去收', async () => {
    const { container } = render(<DelegationNotice sessionId="s1" />)
    await waitFor(() => expect(api.listDelegations).toHaveBeenCalledWith('s1'))
    expect(container.textContent).toBe('')
    // 不是「渲染了一个空壳」: 整块都不在
    expect(screen.queryByTestId(NOTICE)).toBeNull()
    expect(api.revokeDelegation).not.toHaveBeenCalled()
  })

  it('有委托:写明是哪些事不再逐次确认,列出用当前会话号', async () => {
    api.listDelegations.mockResolvedValue(listed('lab-write', 'settings-write'))
    render(<DelegationNotice sessionId="s1" />)
    const notice = await screen.findByTestId(NOTICE)
    expect(notice.textContent).toContain('本次对话里')
    expect(notice.textContent).toContain('改实验室台账')
    expect(notice.textContent).toContain('改应用设置')
    expect(notice.textContent).not.toContain('操作远程访问')
    expect(notice.textContent).toContain('不再逐次确认')
    expect(screen.getByRole('button', { name: '收回' })).toBeTruthy()
  })

  it('三类都委托了:三样都写上', async () => {
    api.listDelegations.mockResolvedValue(listed('lab-write', 'settings-write', 'remote-control'))
    render(<DelegationNotice sessionId="s1" />)
    const notice = await screen.findByTestId(NOTICE)
    expect(notice.textContent).toContain('操作远程访问')
  })

  it('点「收回」:收回这个对话的全部委托,然后重新列出,提示消失', async () => {
    api.listDelegations.mockResolvedValueOnce(listed('lab-write'))
    render(<DelegationNotice sessionId="s1" />)
    fireEvent.click(await screen.findByRole('button', { name: '收回' }))
    expect(api.revokeDelegation).toHaveBeenCalledWith('s1')
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull())
    expect(api.listDelegations).toHaveBeenCalledTimes(2)
  })

  it('换对话:按新的会话号重新列出;新对话没有委托就不显示,不残留上一个对话的', async () => {
    api.listDelegations.mockImplementation(async (sessionId: string) =>
      sessionId === 's1' ? listed('lab-write') : listed(),
    )
    const { rerender } = render(<DelegationNotice sessionId="s1" />)
    await screen.findByTestId(NOTICE)
    rerender(<DelegationNotice sessionId="s2" />)
    await waitFor(() => expect(screen.queryByTestId(NOTICE)).toBeNull())
    expect(api.listDelegations).toHaveBeenLastCalledWith('s2')
  })

  it('换对话:立刻清掉上一个对话的提示,不等新对话的结果回来', async () => {
    let release: ((value: unknown) => void) | undefined
    api.listDelegations.mockImplementation(
      async (sessionId: string) =>
        sessionId === 's1'
          ? listed('lab-write')
          : new Promise((resolve) => {
              release = resolve
            }),
    )
    const { rerender } = render(<DelegationNotice sessionId="s1" />)
    await waitFor(() => expect(screen.getByTestId(NOTICE)).toBeTruthy())
    rerender(<DelegationNotice sessionId="s2" />)
    // 新对话的结果还挂着没回来: 上一个对话的提示这时就已经不在了
    expect(screen.queryByTestId(NOTICE)).toBeNull()
    await act(async () => {
      release?.(listed())
      await Promise.resolve()
    })
  })

  it('上一个对话的列出结果回得晚:不会盖到新对话上', async () => {
    let releaseSlow: ((value: unknown) => void) | undefined
    api.listDelegations.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseSlow = resolve
        }),
    )
    const { rerender } = render(<DelegationNotice sessionId="s1" />)
    rerender(<DelegationNotice sessionId="s2" />)
    await waitFor(() => expect(api.listDelegations).toHaveBeenCalledTimes(2))
    await act(async () => {
      releaseSlow?.(listed('lab-write'))
      await Promise.resolve()
    })
    expect(screen.queryByTestId(NOTICE)).toBeNull()
  })

  it('教师在确认框上点了「也交给你」:提示马上出现', async () => {
    render(<DelegationNotice sessionId="s1" />)
    await waitFor(() => expect(api.listDelegations).toHaveBeenCalledWith('s1'))
    expect(screen.queryByTestId(NOTICE)).toBeNull()
    api.listDelegations.mockResolvedValue(listed('remote-control'))
    act(() => notifyTeacherConfirmChanged())
    expect((await screen.findByTestId(NOTICE)).textContent).toContain('操作远程访问')
  })

  it('列出失败 / 返回的不是清单:当作没有委托,不崩', async () => {
    api.listDelegations.mockRejectedValueOnce(new Error('bridge closed'))
    api.listDelegations.mockResolvedValueOnce({ success: false, error: 'sessionId required' } as never)
    api.listDelegations.mockResolvedValueOnce({ success: true, kinds: 'lab-write' } as never)
    api.listDelegations.mockResolvedValueOnce(null as never)
    const { container, unmount } = render(<DelegationNotice sessionId="s1" />)
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        notifyTeacherConfirmChanged()
        await Promise.resolve()
      })
    }
    await waitFor(() => expect(api.listDelegations).toHaveBeenCalledTimes(4))
    expect(container.textContent).toBe('')
    unmount()
  })

  it('收回失败:提示还在(教师还能再点一次)', async () => {
    api.listDelegations.mockResolvedValue(listed('lab-write'))
    api.revokeDelegation.mockRejectedValueOnce(new Error('boom'))
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      render(<DelegationNotice sessionId="s1" />)
      fireEvent.click(await screen.findByRole('button', { name: '收回' }))
      await waitFor(() => expect(errorLog).toHaveBeenCalled())
      expect(screen.getByTestId(NOTICE)).toBeTruthy()
    } finally {
      errorLog.mockRestore()
    }
  })
})

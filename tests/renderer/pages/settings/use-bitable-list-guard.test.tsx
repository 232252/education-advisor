// =============================================================
// batch 32 — useBitableList 传输层 reject 不得永停 listing
// handleListBitable 的 await 无 try/catch:WebUI 传输层 reject 时
// dispatch 永停 'listing',拉取按钮永久禁用 + unhandled rejection。
// 契约: reject → dispatch ERROR + 错误提示,状态机不卡死。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const listBitableMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  setWindowApi({ feishu: { listBitable: listBitableMock } })
})
afterEach(() => {
  clearWindowApi()
})

import { useBitableList } from '../../../../src/renderer/pages/Settings/hooks/useBitableList'

describe('useBitableList — 传输层异常守卫', () => {
  it('listBitable reject → dispatch ERROR,不永停 listing', async () => {
    listBitableMock.mockRejectedValue(new Error('network down'))
    const dispatchBitList = vi.fn()
    const setBitableListInfo = vi.fn()
    const { result } = renderHook(() =>
      useBitableList({
        appId: 'app-1',
        bitableAppToken: 'token-1',
        dispatchBitList,
        setBitableListInfo,
      }),
    )
    await act(async () => {
      await result.current()
    })
    // 先 LIST 后 ERROR(不得停在 LIST)
    expect(dispatchBitList).toHaveBeenCalledWith({ type: 'LIST' })
    expect(dispatchBitList).toHaveBeenCalledWith({ type: 'ERROR' })
    expect(setBitableListInfo).toHaveBeenCalled()
  })
})
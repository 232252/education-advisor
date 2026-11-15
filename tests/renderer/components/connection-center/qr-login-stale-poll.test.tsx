// =============================================================
// batch 40 — ChannelQrLogin 过期 poll 响应不得覆盖新会话
// poll 回调 await 后仅查 mounted,不校验 loginIdRef.current===loginId。
// 取消/重新扫码后,旧会话在途 poll 返回 expired 会 stopPoll() 杀掉
// 新定时器并置 error/expired。契约: 旧 loginId 的 poll 响应被丢弃,
// 新会话 phase 不受污染。
// =============================================================

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  beginLogin: vi.fn(),
  pollLogin: vi.fn(),
  cancelLogin: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  onConfirmed: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    channels: {
      beginLogin: mocks.beginLogin,
      pollLogin: mocks.pollLogin,
      cancelLogin: mocks.cancelLogin,
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))
vi.mock('../../../../src/renderer/components/connection-center/QrCode', () => ({
  QrCode: ({ value }: { value: string }) => <div data-testid="qr" data-value={value} />,
}))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (key: string, fallback?: string) => fallback ?? key, lang: 'zh' }),
}))

import { ChannelQrLogin } from '../../../../src/renderer/components/connection-center/ChannelQrLogin'

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  mocks.cancelLogin.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('ChannelQrLogin — 过期 poll 守卫', () => {
  it('旧会话在途 poll 晚到不污染新会话 phase', async () => {
    // 第一次 begin → L1
    mocks.beginLogin.mockResolvedValueOnce({ loginId: 'L1', qrContent: 'https://qr/1' })
    // L1 的 poll 挂起(在途)
    const stalePoll = deferred<{ status: string; detail?: string }>()
    mocks.pollLogin.mockImplementationOnce(() => stalePoll.promise)

    render(<ChannelQrLogin channelId="weixin" onConfirmed={mocks.onConfirmed} />)
    fireEvent.click(screen.getByText('开始扫码'))
    await flush()
    expect(screen.getByTestId('qr').dataset.value).toBe('https://qr/1')

    // 触发 L1 的 poll(挂起)
    await advance(2100)
    expect(mocks.pollLogin).toHaveBeenCalledWith('L1')

    // 取消 L1 → 重新 begin → L2
    fireEvent.click(screen.getByText('取消'))
    await flush()
    mocks.beginLogin.mockResolvedValueOnce({ loginId: 'L2', qrContent: 'https://qr/2' })
    mocks.pollLogin.mockResolvedValue({ status: 'pending', detail: '' })
    fireEvent.click(screen.getByText('开始扫码'))
    await flush()
    expect(screen.getByTestId('qr').dataset.value).toBe('https://qr/2')

    // 旧 L1 的 poll 此刻返回 expired
    await act(async () => {
      stalePoll.resolve({ status: 'expired', detail: '二维码已过期' })
      await flush()
    })

    // 新会话 L2 不应被旧 expired 污染: 二维码仍在(非 expired/error 态)
    expect(screen.getByTestId('qr').dataset.value).toBe('https://qr/2')
    // 新会话的 poll 定时器仍存活(继续轮询 L2)
    await advance(2100)
    expect(mocks.pollLogin).toHaveBeenCalledWith('L2')
  })
})
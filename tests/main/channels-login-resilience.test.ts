// =============================================================
// batch 102 — 扫码登录状态机两处韧性缺陷
// ① pollQq catch 一律 error: fetch 网络抖动(fetch failed/ECONNRESET/
//    abort)即终态,二维码永久报废须重扫(weixin 已容忍 abort/timeout);
//    HTTP 5xx/onboard retcode≠0 的瞬时服务端错误同样不该废码。
// ② TTL 过期判定先于终态短路: confirmed 后超 5 分钟再 poll(对话框
//    滞留/补轮询)被覆写 expired,实际凭据已落库渠道已启用,UI 误报
//    "二维码已过期请重新扫码"。
// 契约: 瞬时错误保持 pending 可续轮询至 confirmed;confirmed 终态
//    不受 TTL 覆写;真错误(无效会话/解密失败)仍进 error。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getBotQrcode: vi.fn(),
  getQrcodeStatus: vi.fn(),
  beginQqQrBind: vi.fn(),
  pollQqQrBind: vi.fn(),
  setSecret: vi.fn(),
  update: vi.fn(),
  getSettings: vi.fn(),
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((n: string) => path.join(fileTmpDir(), 'chan-login-resilience', n)),
    isPackaged: false,
  },
}))
vi.mock('../../src/main/services/channels/adapters/weixin/ilink-client', () => ({
  ILinkClient: class {
    getBotQrcode = mocks.getBotQrcode
    getQrcodeStatus = mocks.getQrcodeStatus
  },
}))
vi.mock('../../src/main/services/channels/adapters/qq/onboard', () => ({
  beginQqQrBind: mocks.beginQqQrBind,
  pollQqQrBind: mocks.pollQqQrBind,
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { setSecret: mocks.setSecret },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { update: mocks.update, getSettings: mocks.getSettings },
}))

const { channelLoginSessions } = await import(
  '../../src/main/services/channels/login/session-manager'
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.beginQqQrBind.mockResolvedValue({ scanUrl: 'https://qq/qr', pollToken: 'pt-x' })
  mocks.getSettings.mockReturnValue({ channels: { qq: { appId: '10001' } } })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('pollQq — 瞬时错误不废码', () => {
  it('fetch 网络抖动保持 pending,续轮询可 confirmed(缺陷形态: 一次抖动永久 error)', async () => {
    const b = await channelLoginSessions.begin('qq')
    mocks.pollQqQrBind.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect((await channelLoginSessions.poll(b.loginId)).status).toBe('pending')
    mocks.pollQqQrBind.mockResolvedValueOnce({
      status: 'confirmed',
      credentials: { appId: '10086', clientSecret: 'cs' },
    })
    const r = await channelLoginSessions.poll(b.loginId)
    expect(r.status).toBe('confirmed')
    expect(mocks.setSecret).toHaveBeenCalledWith('qq-client-secret', 'cs')
  })

  it('HTTP 5xx 瞬时错误保持 pending(缺陷形态: 服务端抖动即废码)', async () => {
    const b = await channelLoginSessions.begin('qq')
    mocks.pollQqQrBind.mockResolvedValueOnce({
      status: 'error',
      message: 'poll_bind_result HTTP 502',
    })
    expect((await channelLoginSessions.poll(b.loginId)).status).toBe('pending')
  })

  it('真错误(无效会话)仍进 error(回归锚)', async () => {
    const b = await channelLoginSessions.begin('qq')
    mocks.pollQqQrBind.mockResolvedValueOnce({ status: 'error', message: '无效的登录会话' })
    expect((await channelLoginSessions.poll(b.loginId)).status).toBe('error')
  })
})

describe('poll — confirmed 终态不受 TTL 覆写', () => {
  it('绑定成功 6 分钟后补轮询仍 confirmed(缺陷形态: 覆写 expired 误报重扫)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-18T10:00:00Z'))
    const b = await channelLoginSessions.begin('qq')
    mocks.pollQqQrBind.mockResolvedValueOnce({
      status: 'confirmed',
      credentials: { appId: '10086', clientSecret: 'cs' },
    })
    expect((await channelLoginSessions.poll(b.loginId)).status).toBe('confirmed')
    vi.setSystemTime(new Date('2026-11-18T10:06:00Z'))
    const again = await channelLoginSessions.poll(b.loginId)
    expect(again.status).toBe('confirmed')
    expect(again.bound).toEqual({ appId: '10001' })
  })

  it('pending 会话超 TTL 仍 expired(回归锚)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-18T10:00:00Z'))
    const b = await channelLoginSessions.begin('qq')
    vi.setSystemTime(new Date('2026-11-18T10:06:00Z'))
    expect((await channelLoginSessions.poll(b.loginId)).status).toBe('expired')
  })
})

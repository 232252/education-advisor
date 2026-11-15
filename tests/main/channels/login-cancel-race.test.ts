// =============================================================
// batch 43 — 扫码登录 cancel 与在途 poll 竞态
// poll 进入 pollWeixin 长轮询 await 期间用户 cancel(删会话),
// await 返回 confirmed 后不复查 cancelled,照样 setSecret + enabled=true。
// 契约: 已取消的会话 poll 返回 confirmed 不得写凭据/启用渠道。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  setSecret: vi.fn(),
  update: vi.fn(),
  getQrcodeStatus: vi.fn(),
  getBotQrcode: vi.fn(),
}))

vi.mock('../../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('../../../src/main/services/keystore-service', () => ({
  keystoreService: { setSecret: mocks.setSecret, getSecret: vi.fn(() => '') },
}))
vi.mock('../../../src/main/services/settings-service', () => ({
  settingsService: { update: mocks.update, getSettings: vi.fn(() => ({ channels: {} })) },
}))
vi.mock('../../../src/main/services/channels/adapters/weixin/ilink-client', () => ({
  ILinkClient: class {
    getBotQrcode = mocks.getBotQrcode
    getQrcodeStatus = mocks.getQrcodeStatus
  },
}))
vi.mock('../../../src/main/services/channels/adapters/qq/onboard', () => ({
  beginQqQrBind: vi.fn(),
  pollQqQrBind: vi.fn(),
}))

import { channelLoginSessions } from '../../../src/main/services/channels/login/session-manager'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getBotQrcode.mockResolvedValue({ qrcode: 'qr1', scanUrl: 'https://qr' })
})

describe('channelLoginSessions — cancel 竞态', () => {
  it('cancel 后在途 poll 返回 confirmed 不写凭据/不启用渠道', async () => {
    const statusGate = deferred<{ status: string; botToken?: string; baseUrl?: string }>()
    mocks.getQrcodeStatus.mockImplementationOnce(() => statusGate.promise)

    const begin = await channelLoginSessions.begin('weixin')
    const loginId = begin.loginId

    // poll 进入长轮询(挂起)
    const polling = channelLoginSessions.poll(loginId)
    await Promise.resolve()
    await Promise.resolve()

    // 用户取消
    channelLoginSessions.cancel(loginId)

    // 在途 poll 此刻返回 confirmed
    statusGate.resolve({ status: 'confirmed', botToken: 'tok-123', baseUrl: 'https://api' })
    await polling

    // 已取消: 不得写凭据/启用渠道
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalledWith('channels.weixin.enabled', true)
  })
})
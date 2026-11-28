// batch 136 — 登录会话 gc 删除 confirmed 会话,违背 batch102 契约
// gc 仅按 expiresAt+60s 删,不看 status;batch102 特意让 confirmed 短路 TTL
// (补轮询超 5 分钟不得覆写 expired)。确认绑定 6 分钟后任何 begin 触发 gc
// → 再 poll 返回 expired 误报"重新扫码"。契约: gc 跳过终态 confirmed。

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
    getPath: vi.fn((n: string) => path.join(fileTmpDir(), 'chan-login-gc-test', n)),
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

import { channelLoginSessions } from '../../src/main/services/channels/login/session-manager'

describe('登录会话 gc — confirmed 保护', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mocks.getBotQrcode.mockResolvedValue({ qrcode: 'qr-1', scanUrl: 'https://qr/abc' })
    mocks.getSettings.mockReturnValue({
      channels: { weixin: { baseUrl: 'https://wx/' }, qq: { appId: '10001' } },
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('confirmed 6 分钟后 gc 不得删除,再 poll 仍 confirmed(缺陷形态: expired)', async () => {
    const b = await channelLoginSessions.begin('weixin')
    mocks.getQrcodeStatus.mockResolvedValueOnce({
      status: 'confirmed',
      botToken: 'tok-9',
      baseUrl: 'https://wx.example.com/',
    })
    const r = await channelLoginSessions.poll(b.loginId)
    expect(r.status).toBe('confirmed')

    // 拨过 TTL(5min)+gc 宽限(60s)边界 — 7 分钟确保 now > expiresAt+60s
    vi.advanceTimersByTime(7 * 60 * 1000)
    // 任何 begin 触发 gc
    await channelLoginSessions.begin('weixin')

    const again = await channelLoginSessions.poll(b.loginId)
    expect(again.status).toBe('confirmed')
  })

  it('pending 过期会话 gc 照常清理(回归锚)', async () => {
    const b = await channelLoginSessions.begin('weixin')
    vi.advanceTimersByTime(7 * 60 * 1000)
    await channelLoginSessions.begin('weixin')
    const again = await channelLoginSessions.poll(b.loginId)
    expect(again.status).toBe('expired')
  })
})
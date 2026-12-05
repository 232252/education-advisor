import { describe, expect, it, vi } from 'vitest'
import * as IPC from '../../src/shared/ipc-channels'
import {
  CHANNEL_ACCESS_POLICY,
  canAccessChannel,
  channelAccessClass,
  type WebUiPrincipal,
} from '../../src/main/ipc/access-policy'
import {
  createWebInvokeEvent,
  isLoopbackWebAdminEvent,
  isWebUiNativeDeniedEvent,
} from '../../src/main/ipc/handle'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() } },
  }),
)

const principals: WebUiPrincipal[] = ['host', 'admin', 'web-admin', 'teacher', 'readonly']
const expected: Record<WebUiPrincipal, string[]> = {
  host: ['public-read', 'business-write', 'host-admin', 'native-device'],
  admin: ['public-read', 'business-write', 'host-admin', 'native-device'],
  'web-admin': ['public-read', 'business-write', 'host-admin'],
  teacher: ['public-read', 'business-write'],
  readonly: ['public-read'],
}

const samples = [
  ['agent:list', 'public-read'],
  ['class:create', 'business-write'],
  ['settings:get', 'public-read'],
  ['settings:set', 'host-admin'],
  ['sys:open-dialog', 'native-device'],
  ['remote:status', 'native-device'],
  ['remote:start', 'native-device'],
  ['remote:stop', 'native-device'],
  ['remote:pair', 'native-device'],
  ['remote:revoke', 'native-device'],
] as const

describe('WebUI IPC access policy', () => {
  it('集中策略表与共享通道全集一一对应', () => {
    const shared = Object.values(IPC).sort()
    const classified = Object.keys(CHANNEL_ACCESS_POLICY).sort()
    expect(shared.length).toBeGreaterThan(0)
    expect(classified).toEqual(shared)
  })

  it.each(principals)('%s 的权限矩阵与四类策略一致', (principal) => {
    for (const [channel, accessClass] of samples) {
      expect(channelAccessClass(channel)).toBe(accessClass)
      const surface = principal === 'host' || principal === 'admin' ? 'internal-host' : 'remote-web'
      expect(canAccessChannel(principal, channel, surface).allowed).toBe(expected[principal].includes(accessClass))
    }
  })

  it('远程管理通道在 remote-web 对所有 principal 拒绝，仅内部宿主 host 可用', () => {
    for (const channel of [
      IPC.IPC_REMOTE_ACCESS_STATUS,
      IPC.IPC_REMOTE_ACCESS_START,
      IPC.IPC_REMOTE_ACCESS_STOP,
      IPC.IPC_REMOTE_ACCESS_PAIR,
      IPC.IPC_REMOTE_ACCESS_REVOKE,
      IPC.IPC_REMOTE_ACCESS_LOGIN,
      IPC.IPC_REMOTE_ACCESS_LOGOUT,
    ]) {
      for (const principal of principals) {
        expect(canAccessChannel(principal, channel, 'remote-web')).toMatchObject({
          allowed: false,
          code: 'NATIVE_CAPABILITY_DENIED',
        })
      }
      expect(canAccessChannel('host', channel, 'internal-host').allowed).toBe(true)
    }
  })

  it('未分类通道对所有 principal（含 admin）默认拒绝', () => {
    for (const principal of principals) {
      expect(canAccessChannel(principal, 'future:unclassified')).toMatchObject({ allowed: false })
      expect(canAccessChannel(principal, '')).toMatchObject({ allowed: false })
    }
  })

  it('内部 Host admin 与远程 teacher 的原生能力边界不同', () => {
    expect(isWebUiNativeDeniedEvent({ webUi: true, principal: 'admin', surface: 'internal-host' })).toBe(false)
    expect(isWebUiNativeDeniedEvent({ webUi: true, principal: 'admin', surface: 'remote-web' })).toBe(true)
    expect(isWebUiNativeDeniedEvent({ webUi: true, principal: 'web-admin', surface: 'remote-web' })).toBe(true)
    expect(isWebUiNativeDeniedEvent({ webUi: true, principal: 'teacher' })).toBe(true)
    expect(isWebUiNativeDeniedEvent({ webUi: true, principal: 'readonly' })).toBe(true)
    expect(isWebUiNativeDeniedEvent({})).toBe(false)
  })

  it('loopback Host 管理动作只信任服务端 loopback 标记，不放宽原生能力策略', () => {
    const event = createWebInvokeEvent(() => {}, {
      principal: 'web-admin',
      surface: 'remote-web',
      loopback: true,
    })
    expect(isLoopbackWebAdminEvent(event)).toBe(true)
    expect(isWebUiNativeDeniedEvent(event)).toBe(true)
    expect(isLoopbackWebAdminEvent({ ...event, loopback: false })).toBe(false)
    expect(isLoopbackWebAdminEvent({ ...event, loopback: undefined })).toBe(false)
    expect(isLoopbackWebAdminEvent({ ...event, principal: 'teacher' })).toBe(false)
    expect(isLoopbackWebAdminEvent({ ...event, principal: 'host' })).toBe(false)
    expect(isLoopbackWebAdminEvent({ ...event, surface: 'internal-host' })).toBe(false)
    expect(isLoopbackWebAdminEvent({ webUi: true, principal: 'web-admin', loopback: true })).toBe(false)
    expect(isLoopbackWebAdminEvent({ principal: 'web-admin', loopback: true })).toBe(false)
  })

  it('web-admin 在 remote-web 和 native-device 上都不能获得原生能力', () => {
    for (const channel of ['sys:open-dialog', 'sys:show-update-dialog', 'sys:list-printers']) {
      expect(canAccessChannel('web-admin', channel, 'remote-web')).toMatchObject({
        allowed: false,
        code: 'NATIVE_CAPABILITY_DENIED',
      })
      expect(canAccessChannel('web-admin', channel, 'internal-host')).toMatchObject({ allowed: false })
    }
  })

  it('业务 handler 直接 sender.send 也不能绕过 principal 事件策略', () => {
    const send = vi.fn()
    const event = createWebInvokeEvent(send, { principal: 'readonly', clientId: 'ro-1' })
    expect(event).toMatchObject({ webUi: true, principal: 'readonly', clientId: 'ro-1' })
    event.sender.send('agent:status-update', { ok: true })
    event.sender.send('grading:progress', { done: true })
    event.sender.send('sys:update-progress', { percent: 100 })
    event.sender.send('future:unclassified', {})
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('agent:status-update', { ok: true })
  })
})

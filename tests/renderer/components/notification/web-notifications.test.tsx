import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebNotificationSettings } from '../../../../src/renderer/components/notification/WebNotificationSettings'
import { requestWebSystemNotification } from '../../../../src/renderer/components/notification/web-notifications'
import { setWebUiRuntime } from '../../../../src/renderer/lib/runtime-env'

const requestPermission = vi.fn()
let permission: NotificationPermission = 'default'

beforeEach(() => {
  permission = 'default'
    requestPermission.mockReset().mockImplementation(async () => {
      permission = 'granted'
      return permission
    })
  setWebUiRuntime(true)
  const NotificationMock = Object.assign(vi.fn(), { requestPermission })
  Object.defineProperty(NotificationMock, 'permission', { get: () => permission })
  vi.stubGlobal('Notification', NotificationMock)
})
afterEach(() => {
  setWebUiRuntime(false)
  vi.unstubAllGlobals()
})

describe('Web 通知授权', () => {
  it('用户点击后才请求授权，授权成功显示已授权', async () => {
    render(<WebNotificationSettings />)
    expect(requestPermission).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '授权系统通知' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '已授权' })).toBeTruthy())
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })

  it('拒绝授权时明确说明，仍提示保留应用内通知', async () => {
    permission = 'denied'
    render(<WebNotificationSettings />)
    expect(screen.getByRole('button', { name: '已被浏览器拒绝' })).toBeTruthy()
    expect(screen.getByText(/仍保留在应用内通知中心/)).toBeTruthy()
  })

  it('不支持 Notification 时显示不支持，不请求权限', async () => {
    vi.stubGlobal('Notification', undefined)
    render(<WebNotificationSettings />)
    expect(screen.getByRole('button', { name: '不支持系统通知' })).toBeTruthy()
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('已授权时不重复请求', async () => {
    permission = 'granted'
    expect(await requestWebSystemNotification()).toBe('granted')
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('Electron 不显示 Web 授权入口', () => {
    setWebUiRuntime(false)
    const { container } = render(<WebNotificationSettings />)
    expect(container.childElementCount).toBe(0)
  })
})

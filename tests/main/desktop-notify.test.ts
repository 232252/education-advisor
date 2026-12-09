// =============================================================
// desktop-notify — 主进程桌面通知的公共件
// 渠道连接失败(channel-handlers)与批完汇报(grading/completion)共用。
// 契约:
//   - 「窗口在前台」= 任一个没销毁的窗口有焦点; 取不到窗口列表按不在前台算;
//   - 系统不支持、构造或 show 抛错都只返回 false, 不向上抛(通知失败不影响主流程);
//   - 点通知 → 调用方给的回调; 回调自己抛错也不往外冒。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const mocks = await vi.hoisted(() => {
  class FakeNotification {
    static instances: FakeNotification[] = []
    /** 下一次 new 时抛错(模拟系统通知服务不可用) */
    static constructThrows = false
    /** show() 抛错(模拟系统通知服务半路不可用) */
    static showThrows = false
    on = vi.fn()
    show = vi.fn(() => {
      if (FakeNotification.showThrows) throw new Error('show 失败')
    })
    constructor(readonly options: unknown) {
      if (FakeNotification.constructThrows) throw new Error('通知服务不可用')
      FakeNotification.instances.push(this)
    }
  }
  return {
    windows: [] as Array<{ isDestroyed: () => boolean; isFocused: () => boolean }> | null,
    supported: true,
    FakeNotification,
  }
})

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => mocks.windows },
  Notification: Object.assign(mocks.FakeNotification, { isSupported: () => mocks.supported }),
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

import {
  isAnyWindowFocused,
  revealWindow,
  showDesktopNotification,
} from '../../src/main/services/desktop-notify'

const windowOf = (focused: boolean, destroyed = false) => ({
  isFocused: () => focused,
  isDestroyed: () => destroyed,
})

beforeEach(() => {
  mocks.windows = []
  mocks.supported = true
  mocks.FakeNotification.instances.length = 0
  mocks.FakeNotification.constructThrows = false
  mocks.FakeNotification.showThrows = false
})

describe('isAnyWindowFocused', () => {
  it('没有窗口 / 都没有焦点 → false; 任一个有焦点 → true', () => {
    expect(isAnyWindowFocused()).toBe(false)
    mocks.windows = [windowOf(false), windowOf(false)]
    expect(isAnyWindowFocused()).toBe(false)
    mocks.windows = [windowOf(false), windowOf(true)]
    expect(isAnyWindowFocused()).toBe(true)
  })

  it('已销毁的窗口即使报「有焦点」也不算', () => {
    mocks.windows = [windowOf(true, true), windowOf(false)]
    expect(isAnyWindowFocused()).toBe(false)
  })

  it('取不到窗口列表 → false(不向上抛)', () => {
    mocks.windows = null
    expect(isAnyWindowFocused()).toBe(false)
  })
})

describe('showDesktopNotification', () => {
  it('系统不支持: 不构造通知, 返回 false', () => {
    mocks.supported = false
    expect(showDesktopNotification({ title: '批改完成' })).toBe(false)
    expect(mocks.FakeNotification.instances).toHaveLength(0)
  })

  it('支持: 按标题/正文构造并显示, 返回 true', () => {
    const shown = showDesktopNotification({ title: '批改完成', body: '两份都批好了' })
    expect(shown).toBe(true)
    expect(mocks.FakeNotification.instances).toHaveLength(1)
    const instance = mocks.FakeNotification.instances[0]
    expect(instance?.options).toEqual({ title: '批改完成', body: '两份都批好了', silent: false })
    expect(instance?.show).toHaveBeenCalledTimes(1)
  })

  it('点通知 → 调用方给的回调; 回调抛错不往外冒', () => {
    const onClick = vi.fn(() => {
      throw new Error('窗口已经没了')
    })
    showDesktopNotification({ title: '批改完成', onClick })
    const handler = mocks.FakeNotification.instances[0]?.on.mock.calls[0]?.[1] as () => void
    expect(mocks.FakeNotification.instances[0]?.on).toHaveBeenCalledWith('click', handler)
    expect(() => handler()).not.toThrow()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('没给回调就不挂 click 监听', () => {
    showDesktopNotification({ title: '批改完成' })
    expect(mocks.FakeNotification.instances[0]?.on).not.toHaveBeenCalled()
  })

  it('构造抛错 / show 抛错 → false, 不向上抛', () => {
    mocks.FakeNotification.constructThrows = true
    expect(showDesktopNotification({ title: '批改完成' })).toBe(false)
    expect(mocks.FakeNotification.instances).toHaveLength(0)

    mocks.FakeNotification.constructThrows = false
    mocks.FakeNotification.showThrows = true
    expect(showDesktopNotification({ title: '批改完成' })).toBe(false)
  })
})

describe('revealWindow', () => {
  it('把窗口叫到前面: 先 show 再 focus', () => {
    const order: string[] = []
    const win = {
      show: () => order.push('show'),
      focus: () => order.push('focus'),
      isDestroyed: () => false,
    }
    revealWindow(win as unknown as BrowserWindow)
    expect(order).toEqual(['show', 'focus'])
  })

  it('没有窗口 / 窗口已销毁 / show 抛错 → 不向上抛', () => {
    expect(() => revealWindow(null)).not.toThrow()
    expect(() => revealWindow(undefined)).not.toThrow()
    const destroyed = { show: vi.fn(), focus: vi.fn(), isDestroyed: () => true }
    revealWindow(destroyed as unknown as BrowserWindow)
    expect(destroyed.show).not.toHaveBeenCalled()
    const broken = {
      show: () => {
        throw new Error('窗口已经没了')
      },
      focus: vi.fn(),
      isDestroyed: () => false,
    }
    expect(() => revealWindow(broken as unknown as BrowserWindow)).not.toThrow()
    expect(broken.focus).not.toHaveBeenCalled()
  })
})

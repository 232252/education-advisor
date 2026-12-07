// =============================================================
// connecting-screen — 桥没装上时给人看的那一屏
// 覆盖: 原来的两句话都在、「重试」、「重新连接」(远程访问的页面才有)、
//       文案走 textContent (不会被当成 HTML)、画到 #root 时替换掉原有内容
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildConnectingScreen,
  renderConnectingScreen,
} from '../../../src/renderer/lib/connecting-screen'

const LOCAL_MESSAGE = '无法连上本机 WebUI。请先确认桌面应用正在运行'

describe('connecting-screen', () => {
  let root: HTMLElement

  beforeEach(() => {
    root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
  })
  afterEach(() => root.remove())

  it('有说明和「重试」; 按钮至少 48px 高', () => {
    const onRetry = vi.fn()
    const el = buildConnectingScreen({ message: LOCAL_MESSAGE, onRetry })
    expect(el.textContent).toContain(LOCAL_MESSAGE)
    expect(el.textContent).toContain('Education Advisor WebUI')
    const buttons = el.querySelectorAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].textContent).toBe('重试')
    expect(buttons[0].style.minHeight).toBe('48px')
    buttons[0].click()
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('给了 onResume (远程访问的页面) 就多一个「重新连接」; 提示语也画出来', () => {
    const onResume = vi.fn()
    const el = buildConnectingScreen({
      message: '会话已失效',
      hint: '请在电脑上检查远程访问设置',
      onResume,
      onRetry: vi.fn(),
    })
    expect(el.textContent).toContain('请在电脑上检查远程访问设置')
    const labels = [...el.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual(['重试', '重新连接'])
    el.querySelectorAll('button')[1].click()
    expect(onResume).toHaveBeenCalledTimes(1)
  })

  it('文案里的尖括号不会被当成标签', () => {
    const el = buildConnectingScreen({
      message: '<img src=x onerror=alert(1)>',
      onRetry: vi.fn(),
    })
    expect(el.querySelector('img')).toBeNull()
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('renderConnectingScreen 画到 #root 并替换原有内容', () => {
    root.innerHTML = '<p>旧内容</p>'
    renderConnectingScreen({ message: LOCAL_MESSAGE, onResume: vi.fn() }, vi.fn())
    expect(root.textContent).not.toContain('旧内容')
    expect(root.textContent).toContain(LOCAL_MESSAGE)
    expect([...root.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      '重试',
      '重新连接',
    ])
  })

  it('renderConnectingScreen: 找不到 #root 时报错', () => {
    root.remove()
    expect(() => renderConnectingScreen({ message: 'x' }, vi.fn())).toThrow(
      'Root element #root not found',
    )
  })
})

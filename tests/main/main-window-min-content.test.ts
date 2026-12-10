// =============================================================
// 桌面主窗口的最小尺寸按「内容区」算 (ADR 0025)
// 缺陷形态: minWidth 是外框宽度。Windows 上扣掉边框之后内容区只有 1008px —— 紧凑布局的断点
// 从 767px 提到 1023px 之后, 把窗口拖到最窄 (小笔记本上贴到半屏, 正好被夹到最小宽度) 页面就掉进
// 紧凑布局: 侧边栏没了、换成底部标签栏, 而这一批对外的说法是「电脑上不变」。
// 契约: 建好窗口之后按当时量到的边框把最小尺寸补足, 内容区最小仍是桌面的 1024×640。
// =============================================================

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 测试替身的形状 (类定义在 vi.hoisted 里, 外面拿不到它的类型)。 */
interface FakeWindowLike {
  options: Record<string, unknown>
  minimum: [number, number]
}

const { FakeWindow, state } = vi.hoisted(() => {
  const state = {
    instances: [] as Array<{ options: Record<string, unknown>; minimum: [number, number] }>,
    // 建出来的外框尺寸与边框: 各用例自己改
    outer: [1400, 900] as [number, number],
    frame: { width: 16, height: 39 },
  }
  class FakeWindow {
    options: Record<string, unknown>
    minimum: [number, number]
    constructor(options: Record<string, unknown>) {
      this.options = options
      this.minimum = [options.minWidth as number, options.minHeight as number]
      state.instances.push(this)
    }
    getSize(): [number, number] {
      return state.outer
    }
    getContentSize(): [number, number] {
      return [state.outer[0] - state.frame.width, state.outer[1] - state.frame.height]
    }
    setMinimumSize(width: number, height: number): void {
      this.minimum = [width, height]
    }
  }
  return { FakeWindow, state }
})

vi.mock('electron', () => ({ BrowserWindow: FakeWindow }))
vi.mock('../../src/main/services/tray-service', () => ({ resolveIconPath: vi.fn() }))

import {
  MIN_CONTENT_HEIGHT,
  MIN_CONTENT_WIDTH,
  createMainWindow,
} from '../../src/main/bootstrap/window'

const window = (): FakeWindowLike => state.instances[0]

beforeEach(() => {
  state.instances.length = 0
  state.outer = [1400, 900]
  state.frame = { width: 16, height: 39 }
})

describe('桌面主窗口的最小尺寸按内容区算', () => {
  it('建窗口时给的最小尺寸仍是桌面的 1024×640', () => {
    createMainWindow(undefined)
    expect(window().options.minWidth).toBe(1024)
    expect(window().options.minHeight).toBe(640)
    expect(MIN_CONTENT_WIDTH).toBe(1024)
    expect(MIN_CONTENT_HEIGHT).toBe(640)
  })

  it('建好之后按量到的边框补足: Windows 上边框 16×39, 最小外框是 1040×679', () => {
    createMainWindow(undefined)
    expect(window().minimum).toEqual([1040, 679])
  })

  it('左右没有边框的平台 (macOS) 上最小外框就是 1024×668', () => {
    state.frame = { width: 0, height: 28 }
    createMainWindow(undefined)
    expect(window().minimum).toEqual([1024, 668])
  })

  it('建窗口时被夹小过 (窄屏 runner), 边框照样量得出来、不用建窗口时给的尺寸', () => {
    state.outer = [1024, 720]
    createMainWindow(undefined)
    // 内容区此时是 1008×681: 边框仍是 16×39
    expect(window().minimum).toEqual([1040, 679])
  })

  it('量出来的内容区比外框还大 (不该出现的读数) 时, 最小尺寸不往小里调', () => {
    state.frame = { width: -8, height: -12 }
    createMainWindow(undefined)
    expect(window().minimum).toEqual([1024, 640])
  })

  it('内容区的最小宽度始终比紧凑布局的断点宽 (两处的数不许各改各的)', () => {
    const source = readFileSync(
      path.join(import.meta.dirname, '../../src/renderer/hooks/useCompactLayout.ts'),
      'utf8',
    )
    const breakpoint = Number(/export const COMPACT_MEDIA_QUERY = '\(max-width: (\d+)px\)'/.exec(source)?.[1])
    expect(Number.isInteger(breakpoint)).toBe(true)
    // 断点 (含) 以下是紧凑布局; 桌面窗口的内容区至少比它宽 1 像素
    expect(MIN_CONTENT_WIDTH).toBeGreaterThan(breakpoint)
  })
})

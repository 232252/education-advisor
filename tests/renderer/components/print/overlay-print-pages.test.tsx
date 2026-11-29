// =============================================================
// batch 246 — 套打的可打印页(OverlayPrintPages.tsx:OverlayPage / CalibrationPrintPage)
//
// 这两个组件是真正送去打印的东西:纸页上的分数、批注、总分、底图,以及校准页的刻度与十字。
// 此前没有任何直接渲染用例——OverlayPrintDocument 的四个用例都以 views=[] 渲染,走不到它们。
// 从 OverlayPrintDocument.tsx 原样搬出时补上,锁的是打印件上看得见的东西。
// =============================================================

import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def: string) => def }),
}))

import { CalibrationPrintPage, OverlayPage } from '../../../../src/renderer/components/print/OverlayPrintPages'

const A4 = { id: 'a4', label: 'A4', widthMm: 210, heightMm: 297 }

/** jsdom 不量布局(clientWidth / clientHeight 恒为 0):测试里自己给页面尺寸;ResizeObserver 在 beforeEach 里统一给 */
function measurePageAs(width: number, height: number): () => void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => width,
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => height,
  })
  return () => {
    delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth
    delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight
  }
}

beforeEach(() => {
  // jsdom 没有 ResizeObserver:组件挂载后会 new 一个来跟着页面尺寸
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

const mark = { questionId: 'q-1', page: 0, xMm: 30.5, yMm: 40, pt: 12, text: '9', kind: 'score' as const }
const note = {
  questionId: 'q-1',
  page: 0,
  index: 0,
  header: '① 9/12',
  lines: ['-2 单位未换算', '-1 未画受力图'],
  xMm: 20,
  yMm: 50,
  pt: 9,
  lineHeightMm: 6,
  widthMm: 40,
}
const total = { page: 0 as const, xMm: 170, yMm: 15, mainPt: 22, subPt: 10, mainText: '86', subText: '/100' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OverlayPage — 一页纸上的红痕与底图', () => {
  it('按纸张规格出页;分数、批注、总分落在各自的毫米位置上,行高按毫米换算', () => {
    const { container } = render(
      <OverlayPage spec={A4} marks={[mark]} notes={[note]} total={total} />,
    )
    const page = container.querySelector('.overlay-page') as HTMLElement
    expect(page.style.width).toBe('210mm')
    expect(page.style.height).toBe('297mm')

    const marks = container.querySelectorAll('.handwriting-mark')
    // 总分 1 + 分数 1 + 批注 1
    expect(marks).toHaveLength(3)
    const score = screen.getByText('9', { selector: '.text-red-700.leading-none' })
    expect((score as HTMLElement).style.left).toBe('30.5mm')
    expect((score as HTMLElement).style.top).toBe('40mm')
    expect((score as HTMLElement).style.fontSize).toBe('12pt')

    const header = screen.getByText('① 9/12')
    const noteBox = header.parentElement as HTMLElement
    expect(noteBox.style.left).toBe('20mm')
    expect(noteBox.style.width).toBe('40mm')
    // 行高 = 毫米行高 ÷ 每磅毫米数(0.3528):6mm ÷ (9 × 0.3528);jsdom 序列化时保留 6 位有效数字
    expect(Number.parseFloat(noteBox.style.lineHeight)).toBeCloseTo(6 / (9 * 0.3528), 5)
    expect(screen.getByText('-2 单位未换算')).toBeTruthy()
    expect(screen.getByText('-1 未画受力图')).toBeTruthy()

    expect(screen.getByText('86', { selector: 'span' })).toBeTruthy()
    expect(screen.getByText('/100')).toBeTruthy()
  })

  it('没有底图就只印红痕(不留空图片框)', () => {
    const { container } = render(<OverlayPage spec={A4} marks={[]} notes={[]} total={null} />)
    expect(container.querySelector('img')).toBeNull()
  })

  it('有底图、没有四点:底图铺满整页', () => {
    const { container } = render(
      <OverlayPage spec={A4} underlayUrl="data:image/jpeg;base64,QUJD" marks={[]} notes={[]} total={null} />,
    )
    const img = container.querySelector('img.overlay-underlay') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('data:image/jpeg;base64,QUJD')
    expect(img.classList.contains('object-fill')).toBe(true)
    expect(img.style.transform).toBe('')
  })

  it('有底图、有四点、页面还没量出尺寸:不画底图(宁可少一层,也不印没拉正的卷面)', () => {
    const quad = { tl: { x: 0, y: 0 }, tr: { x: 100, y: 0 }, br: { x: 100, y: 140 }, bl: { x: 0, y: 140 } }
    const { container } = render(
      <OverlayPage
        spec={A4}
        underlayUrl="data:image/jpeg;base64,QUJD"
        underlayQuad={quad as never}
        underlaySize={{ width: 1000, height: 1400 }}
        marks={[]}
        notes={[]}
        total={null}
      />,
    )
    expect(container.querySelector('img')).toBeNull()
  })

  it('有底图、有四点、量出了页面尺寸:底图按原图像素铺开,再用单应矩阵拉正', () => {
    const restore = measurePageAs(794, 1123)
    try {
      // 原图 1000×1400 上的纸面四角(像素)
      const quad = {
        tl: { x: 100, y: 120 },
        tr: { x: 900, y: 110 },
        br: { x: 910, y: 1300 },
        bl: { x: 90, y: 1290 },
      }
      const { container } = render(
        <OverlayPage
          spec={A4}
          underlayUrl="data:image/jpeg;base64,QUJD"
          underlayQuad={quad as never}
          underlaySize={{ width: 1000, height: 1400 }}
          marks={[]}
          notes={[]}
          total={null}
        />,
      )
      const img = container.querySelector('img.overlay-underlay') as HTMLImageElement
      expect(img).toBeTruthy()
      expect(img.style.width).toBe('1000px')
      expect(img.style.height).toBe('1400px')
      // jsdom 把零长度归一成 0px
      expect(img.style.transformOrigin).toBe('0px 0px')
      expect(img.style.transform).toMatch(/^matrix3d\(/)
      expect(img.style.transform).not.toContain('NaN')
    } finally {
      restore()
    }
  })
})

describe('CalibrationPrintPage — 套打校准页', () => {
  it('A4:刻度 0–100 毫米每毫米一格(横竖各 101 格),三个数字标注,四角十字离边 10 毫米', () => {
    const { container } = render(<CalibrationPrintPage spec={A4} />)
    const page = container.querySelector('.overlay-page') as HTMLElement
    expect(page.style.width).toBe('210mm')
    expect(page.style.height).toBe('297mm')

    // 深色小格:横 101 + 竖 101 + 两条基线
    const dark = container.querySelectorAll('.bg-gray-800')
    expect(dark).toHaveLength(204)
    // 十字:四角各一横一竖
    const red = [...container.querySelectorAll('.bg-red-600')] as HTMLElement[]
    expect(red).toHaveLength(8)
    const lefts = red.map((el) => el.style.left)
    const tops = red.map((el) => el.style.top)
    expect(lefts).toContain('200mm')
    expect(tops).toContain('287mm')
    expect(lefts).toContain('10mm')

    expect(screen.getAllByText('100')).toHaveLength(2)
    expect(screen.getByText('100mm')).toBeTruthy()
    // 示例红痕与页脚说明都在(教师照着它量偏移)
    expect(screen.getByText('86')).toBeTruthy()
    expect(screen.getByText(/实际大小 100%/)).toBeTruthy()
  })
})

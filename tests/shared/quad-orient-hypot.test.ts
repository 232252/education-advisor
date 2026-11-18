// batch 118 — orientQuadForSpec 旋转择优度量只取 x/y 分量
// ratio=|tr.x-tl.x|/|bl.y-tl.y|,r1(转90°)的 tr-tl 是竖边 x 差≈0,
// 度量退化为倾斜量之比与宽高比无关;强透视倾斜时误选 r2(仍横向)。
// 修复: Math.hypot 全边长度量。

import { describe, expect, it } from 'vitest'
import { orientQuadForSpec } from '../../src/shared/grading-geometry'
import type { PageQuad, PaperSpec } from '../../src/shared/types'

const A4_PORTRAIT: PaperSpec = { widthMm: 210, heightMm: 297 } as PaperSpec

function quad(tl: [number, number], tr: [number, number], br: [number, number], bl: [number, number]): PageQuad {
  return {
    tl: { x: tl[0], y: tl[1] },
    tr: { x: tr[0], y: tr[1] },
    br: { x: br[0], y: br[1] },
    bl: { x: bl[0], y: bl[1] },
    source: 'ai',
    confidence: 0.75,
    imageWidth: 2000,
    imageHeight: 1500,
  } as PageQuad
}

/** 定向语义: 旋转只重标角点不改坐标 — 验证输出 tl→tr 边是「短边」(竖向口径) */
function topEdgeIsShort(q: PageQuad): boolean {
  const top = Math.hypot(q.tr.x - q.tl.x, q.tr.y - q.tl.y)
  const left = Math.hypot(q.bl.x - q.tl.x, q.bl.y - q.tl.y)
  return top < left
}

describe('orientQuadForSpec — 倾斜四边形择优', () => {
  it('横向强透视(左边 x 倾斜大)转竖向口径(缺陷形态: 误选仍横向的 r2)', () => {
    // 横向拍摄(w>h): 顶边长 1200,左边 x 倾斜 300、y 倾斜 800
    const q = quad([100, 100], [1300, 150], [1400, 900], [400, 950])
    const out = orientQuadForSpec(q, A4_PORTRAIT)
    // 竖纸规格: 输出 tl→tr 应为短边(原横向长边被转到侧边)
    expect(topEdgeIsShort(out)).toBe(true)
  })

  it('方向已匹配不旋转(回归锚)', () => {
    const q = quad([100, 100], [900, 100], [900, 1300], [100, 1300])
    const out = orientQuadForSpec(q, A4_PORTRAIT)
    expect(out).toEqual(q)
  })

  it('轻微抖动横向转竖向(回归锚)', () => {
    const q = quad([100, 100], [1300, 110], [1290, 900], [110, 890])
    const out = orientQuadForSpec(q, A4_PORTRAIT)
    expect(topEdgeIsShort(out)).toBe(true)
  })
})
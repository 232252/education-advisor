// =============================================================
// 套打的可打印页(batch246,从 OverlayPrintDocument.tsx 原样搬出):
//   - OverlayPage:一页纸——底图(没有四点就铺满整页;有四点且量出了页面尺寸,用单应矩阵拉正)、
//     总分、每题分数、页边批注,全部按毫米定位。这是真正送去打印的东西。
//   - CalibrationPrintPage:套打校准页(0–100 毫米刻度、四角十字、示例红痕),教师照着它量打印偏移。
// 红痕排在哪、多大字号由 @shared/overlay-layout 的 layoutOverlayPaper 决定,这里只负责把它们画到纸上。
// 搬出的理由:OverlayPrintDocument.tsx 1145 行里,工作台(屏幕上的预览与操作)和打印页混在一个文件;
// 两个打印页不依赖工作台的任何状态,单独成文件后可以直接渲染测试(tests/renderer/components/print/)。
// 纯搬运,函数体逐字不变。
// =============================================================

import type { PageQuad, PaperSpec } from '@shared/grading-geometry'
import { homographyToCssMatrix3d, quadToPageCssHomography } from '@shared/grading-geometry'
import type { OverlayPaperLayout } from '@shared/overlay-layout'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../../i18n'

function ptToMm(pt: number): number {
  return pt * 0.3528
}

export interface OverlayPageProps {
  spec: PaperSpec
  underlayUrl?: string
  underlayQuad?: PageQuad | null
  underlaySize?: { width: number; height: number }
  marks: OverlayPaperLayout['pages'][number]['marks']
  notes: OverlayPaperLayout['pages'][number]['notes']
  total: OverlayPaperLayout['total']
}

export function OverlayPage({
  spec,
  underlayUrl,
  underlayQuad,
  underlaySize,
  marks,
  notes,
  total,
}: OverlayPageProps) {
  const pageRef = useRef<HTMLDivElement | null>(null)
  const [pagePx, setPagePx] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    const el = pageRef.current
    if (!el) return
    const update = () => {
      const width = el.clientWidth
      const height = el.clientHeight
      if (width > 0 && height > 0) setPagePx({ width, height })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const warp = useMemo(() => {
    if (!underlayQuad || !pagePx || !underlaySize) return null
    const h = quadToPageCssHomography(underlayQuad, pagePx.width, pagePx.height)
    if (!h) return null
    return homographyToCssMatrix3d(h)
  }, [underlayQuad, pagePx, underlaySize])

  return (
    <div
      ref={pageRef}
      className="overlay-page relative mx-auto overflow-hidden bg-white"
      style={{ width: `${spec.widthMm}mm`, height: `${spec.heightMm}mm` }}
    >
      {underlayUrl && warp && underlaySize ? (
        <img
          src={underlayUrl}
          alt=""
          className="overlay-underlay pointer-events-none absolute left-0 top-0 max-w-none"
          style={{
            width: `${underlaySize.width}px`,
            height: `${underlaySize.height}px`,
            transformOrigin: '0 0',
            transform: warp,
          }}
        />
      ) : underlayUrl && !underlayQuad ? (
        <img
          src={underlayUrl}
          alt=""
          className="overlay-underlay pointer-events-none absolute inset-0 h-full w-full object-fill"
        />
      ) : null}
      {total && (
        <div
          className="overlay-ink handwriting-mark absolute whitespace-nowrap text-red-700"
          style={{ left: `${total.xMm}mm`, top: `${total.yMm}mm` }}
        >
          <span style={{ fontSize: `${total.mainPt}pt`, lineHeight: 1 }}>{total.mainText}</span>
          <span style={{ fontSize: `${total.subPt}pt` }}>{total.subText}</span>
        </div>
      )}
      {marks.map((m) => (
        <div
          key={m.questionId}
          className="overlay-ink handwriting-mark absolute whitespace-nowrap leading-none text-red-700"
          style={{ left: `${m.xMm}mm`, top: `${m.yMm}mm`, fontSize: `${m.pt}pt` }}
        >
          {m.text}
        </div>
      ))}
      {notes.map((n) => (
        <div
          key={n.questionId}
          className="overlay-ink overlay-note handwriting-mark absolute text-red-800"
          style={{
            left: `${n.xMm}mm`,
            top: `${n.yMm}mm`,
            width: `${n.widthMm}mm`,
            fontSize: `${n.pt}pt`,
            lineHeight: `${n.lineHeightMm / ptToMm(n.pt)}`,
          }}
        >
          <div className="font-semibold whitespace-nowrap">{n.header}</div>
          {n.lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 批注行序即稳定键
            <div key={`${n.questionId}-line-${i}`} className="whitespace-nowrap">
              {line}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function CalibrationPrintPage({ spec }: { spec: PaperSpec }) {
  const { t } = useT()
  const ticks = Array.from({ length: 101 }, (_, i) => i)
  const crossAt = [
    { x: 10, y: 10 },
    { x: spec.widthMm - 10, y: 10 },
    { x: spec.widthMm - 10, y: spec.heightMm - 10 },
    { x: 10, y: spec.heightMm - 10 },
  ]
  return (
    <div className="overlay-paper">
      <div
        className="overlay-page relative mx-auto bg-white"
        style={{ width: `${spec.widthMm}mm`, height: `${spec.heightMm}mm` }}
      >
        <div
          className="absolute border border-dashed border-gray-300"
          style={{
            left: '6mm',
            top: '6mm',
            width: `${spec.widthMm - 12}mm`,
            height: `${spec.heightMm - 12}mm`,
          }}
        />
        <div
          className="absolute bg-gray-800"
          style={{ left: '30mm', top: '60mm', width: '100mm', height: '0.3mm' }}
        />
        {ticks.map((mm) => (
          <div
            key={`h${mm}`}
            className="absolute bg-gray-800"
            style={{
              left: `${30 + mm}mm`,
              top: `${60 - (mm % 10 === 0 ? 5 : mm % 5 === 0 ? 3.2 : 1.8)}mm`,
              width: '0.3mm',
              height: `${mm % 10 === 0 ? 5 : mm % 5 === 0 ? 3.2 : 1.8}mm`,
            }}
          />
        ))}
        {[0, 50, 100].map((mm) => (
          <span
            key={`hl${mm}`}
            className="absolute text-[8pt] text-gray-700"
            style={{ left: `${28 + mm}mm`, top: '53mm' }}
          >
            {mm}
          </span>
        ))}
        <span
          className="absolute text-[9pt] font-medium text-gray-800"
          style={{ left: '70mm', top: '48mm' }}
        >
          100mm
        </span>
        <div
          className="absolute bg-gray-800"
          style={{ left: '60mm', top: '30mm', width: '0.3mm', height: '100mm' }}
        />
        {ticks.map((mm) => (
          <div
            key={`v${mm}`}
            className="absolute bg-gray-800"
            style={{
              left: `${60 - (mm % 10 === 0 ? 5 : mm % 5 === 0 ? 3.2 : 1.8)}mm`,
              top: `${30 + mm}mm`,
              width: `${mm % 10 === 0 ? 5 : mm % 5 === 0 ? 3.2 : 1.8}mm`,
              height: '0.3mm',
            }}
          />
        ))}
        {[0, 50, 100].map((mm) => (
          <span
            key={`vl${mm}`}
            className="absolute text-[8pt] text-gray-700"
            style={{ left: '48mm', top: `${28.5 + mm}mm` }}
          >
            {mm}
          </span>
        ))}
        {crossAt.map((c) => (
          <div key={`cross-${c.x}-${c.y}`}>
            <div
              className="absolute bg-red-600"
              style={{ left: `${c.x - 6}mm`, top: `${c.y}mm`, width: '12mm', height: '0.3mm' }}
            />
            <div
              className="absolute bg-red-600"
              style={{ left: `${c.x}mm`, top: `${c.y - 6}mm`, width: '0.3mm', height: '12mm' }}
            />
          </div>
        ))}
        <div
          className="handwriting-mark absolute text-red-700"
          style={{ left: '80mm', top: '80mm' }}
        >
          <div style={{ fontSize: '20pt', lineHeight: 1 }}>
            86<span style={{ fontSize: '10pt' }}>/100</span>
          </div>
          <div className="mt-2" style={{ fontSize: '13pt' }}>
            ✓ ✗ 9/12
          </div>
          <div className="mt-2 whitespace-pre-wrap" style={{ fontSize: '8pt', width: '30mm' }}>
            {t('page.grading.overlay.calibrationSample', '① 9/12\n-2 单位未换算\n-1 未画受力图')}
          </div>
        </div>
        <span
          className="absolute text-[7pt] text-gray-500"
          style={{ left: '10mm', top: `${spec.heightMm - 8}mm` }}
        >
          {t(
            'page.grading.overlay.calibrationFooter',
            'Education Advisor 套打校准页 — 打印时选「实际大小 100%」',
          )}
        </span>
      </div>
    </div>
  )
}

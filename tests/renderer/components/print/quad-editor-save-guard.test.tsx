// =============================================================
// batch 142 — QuadEditorDialog 两处缺陷
// ①save 未查 getTask 信封: 失败时按 page+1 伪造四角数组,末页保存
//   恰绕过长度守卫 → [null,null,quad] 整体落盘清空其他页已存四角。
//   契约: getTask 失败/找不到卷 → 报错且绝不调用 saveQuads。
// ②Esc 双监听穿透: 对话框与外层 PrintOverlay 都挂 window keydown,
//   Esc 同时关掉整个打印浮层(未保存拖角+整个工作台上下文丢失)。
//   契约: 对话框开着时 Esc 只关对话框;无对话框时外层 Esc 照常关闭。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getTask: vi.fn(),
  saveQuads: vi.fn(),
}))
const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { getTask: mocks.getTask, saveQuads: mocks.saveQuads } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def: string) => def }),
  tr: (_k: string, _v: unknown, def?: string) => def ?? _k,
}))
vi.mock('../../../../src/renderer/components/Button', () => ({
  Button: ({ children, onClick }: { children: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}))

import { PrintOverlay } from '../../../../src/renderer/components/print/PrintOverlay'
import { QuadEditorDialog } from '../../../../src/renderer/components/print/QuadEditorDialog'

const SIZE = { width: 1000, height: 1400 }
const QUAD = {
  tl: { x: 10, y: 10 },
  tr: { x: 990, y: 10 },
  br: { x: 990, y: 1390 },
  bl: { x: 10, y: 1390 },
  source: 'manual' as const,
  confidence: 1,
  imageWidth: 1000,
  imageHeight: 1400,
  detectedAt: '2026-01-01T00:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.saveQuads.mockResolvedValue({ success: true })
})

describe('QuadEditorDialog.save — getTask 失败不得伪造四角数组', () => {
  it('getTask 失败信封: 报错且不调用 saveQuads(末页场景)', async () => {
    mocks.getTask.mockResolvedValue({ success: false, error: 'disk busy' })
    render(
      <QuadEditorDialog
        taskId="t1"
        paperId="p1"
        page={2}
        imageUrls={['a', 'b', 'c']}
        naturalSize={SIZE}
        initialQuad={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    // 缺陷形态: pageCount=page+1=3 恰等真实页数,[null,null,quad] 落盘
    expect(mocks.saveQuads).not.toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
  })

  it('getTask 成功但找不到该卷: 同样拒绝保存', async () => {
    mocks.getTask.mockResolvedValue({ success: true, data: { papers: [] } })
    render(
      <QuadEditorDialog
        taskId="t1"
        paperId="p1"
        page={0}
        imageUrls={['a']}
        naturalSize={SIZE}
        initialQuad={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    expect(mocks.saveQuads).not.toHaveBeenCalled()
  })

  it('getTask 成功: 只替换当前页,其余页四角保留(回归锚)', async () => {
    const existing = [QUAD, null, QUAD]
    mocks.getTask.mockResolvedValue({
      success: true,
      data: { papers: [{ id: 'p1', files: [{}, {}, {}], overlayQuads: existing }] },
    })
    render(
      <QuadEditorDialog
        taskId="t1"
        paperId="p1"
        page={1}
        imageUrls={['a', 'b', 'c']}
        naturalSize={SIZE}
        initialQuad={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mocks.saveQuads).toHaveBeenCalledTimes(1))
    const saved = mocks.saveQuads.mock.calls[0][2] as Array<unknown>
    expect(saved).toHaveLength(3)
    expect(saved[0]).toEqual(QUAD)
    expect(saved[1]).toBeTruthy()
    expect(saved[2]).toEqual(QUAD)
  })
})

describe('Esc 层级 — 对话框拦截后外层浮层不关闭', () => {
  it('对话框开着: Esc 只关对话框,PrintOverlay 保持', async () => {
    const onDialogClose = vi.fn()
    const onOverlayClose = vi.fn()
    render(
      <PrintOverlay title="套打" onClose={onOverlayClose}>
        <QuadEditorDialog
          taskId="t1"
          paperId="p1"
          page={0}
          imageUrls={['a']}
          naturalSize={SIZE}
          initialQuad={null}
          onClose={onDialogClose}
          onSaved={vi.fn()}
        />
      </PrintOverlay>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onDialogClose).toHaveBeenCalledTimes(1)
    // 缺陷形态: 两个 window 监听都触发,整个打印浮层被连带关闭
    expect(onOverlayClose).not.toHaveBeenCalled()
  })

  it('无对话框: Esc 照常关闭外层浮层(回归锚)', () => {
    const onOverlayClose = vi.fn()
    render(
      <PrintOverlay title="套打" onClose={onOverlayClose}>
        <div>content</div>
      </PrintOverlay>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onOverlayClose).toHaveBeenCalledTimes(1)
  })
})
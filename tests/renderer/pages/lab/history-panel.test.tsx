// =============================================================
// HistoryPanel — 撤销资格判定（与 Rust `lab undo` 同口径）
// Rust 只允许撤销「最近一次未撤销」的变更，且拒绝撤销 undo 记录本身。
// UI 必须提前禁用而不是让用户点了再吃错误。
// =============================================================

import type { LabChangeSummary } from '@shared/api/lab'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HistoryPanel } from '../../../../src/renderer/pages/Lab/HistoryPanel'

function change(overrides: Partial<LabChangeSummary> & { id: string }): LabChangeSummary {
  return {
    kind: 'item-upsert',
    operator: 'teacher',
    timestamp: '2026-12-04T00:00:00Z',
    baseRevision: 1,
    resultRevision: 2,
    undoneBy: null,
    ...overrides,
  }
}

afterEach(() => cleanup())

describe('HistoryPanel', () => {
  it('没有变更时给空态，且不出现撤销按钮', () => {
    render(<HistoryPanel changes={[]} busy={false} onUndo={vi.fn()} onExport={vi.fn()} />)
    expect(screen.getByText('还没有任何变更')).toBeTruthy()
    expect(screen.queryByTestId('lab-undo')).toBeNull()
  })

  it('只有最新的未撤销记录可撤销', () => {
    // 倒序：最新在前
    const changes = [
      change({ id: 'chg_3', kind: 'item-delete', baseRevision: 2, resultRevision: 3 }),
      change({ id: 'chg_2', baseRevision: 1, resultRevision: 2 }),
      change({ id: 'chg_1', kind: 'import', baseRevision: 0, resultRevision: 1 }),
    ]
    render(<HistoryPanel changes={changes} busy={false} onUndo={vi.fn()} onExport={vi.fn()} />)
    const undoButtons = screen.getAllByTestId('lab-undo')
    expect(undoButtons).toHaveLength(1)
    expect(screen.getByTestId('lab-change-chg_3').querySelector('[data-testid="lab-undo"]')).toBeTruthy()
    expect(screen.queryByText('只能撤销最近一次未撤销的变更')).toBeNull()
  })

  it('已撤销的记录带徽标且不可撤销', () => {
    const changes = [
      change({ id: 'chg_3', kind: 'undo', undoneBy: null }),
      change({ id: 'chg_2', undoneBy: 'chg_3' }),
    ]
    render(<HistoryPanel changes={changes} busy={false} onUndo={vi.fn()} onExport={vi.fn()} />)
    expect(screen.getByText('已撤销')).toBeTruthy()
    // 最新未撤销的是 undo 记录 → 整体不可撤销
    expect(screen.queryByTestId('lab-undo')).toBeNull()
    expect(screen.getByText('只能撤销最近一次未撤销的变更')).toBeTruthy()
  })

  it('全部已撤销时没有可撤销项', () => {
    const changes = [
      change({ id: 'chg_2', kind: 'undo', undoneBy: 'chg_3' }),
      change({ id: 'chg_1', undoneBy: 'chg_2' }),
    ]
    render(<HistoryPanel changes={changes} busy={false} onUndo={vi.fn()} onExport={vi.fn()} />)
    expect(screen.queryByTestId('lab-undo')).toBeNull()
    expect(screen.getByText('只能撤销最近一次未撤销的变更')).toBeTruthy()
  })

  it('撤销按钮透传那条记录，导出按钮触发 onExport', () => {
    const onUndo = vi.fn()
    const onExport = vi.fn()
    const target = change({ id: 'chg_9' })
    render(<HistoryPanel changes={[target]} busy={false} onUndo={onUndo} onExport={onExport} />)
    fireEvent.click(screen.getByTestId('lab-undo'))
    expect(onUndo).toHaveBeenCalledWith(target)
    fireEvent.click(screen.getByTestId('lab-export'))
    expect(onExport).toHaveBeenCalledTimes(1)
  })

  it('未知 kind 回退显示原始值，不吞掉记录', () => {
    render(
      <HistoryPanel
        changes={[change({ id: 'chg_1', kind: 'future-kind' })]}
        busy={false}
        onUndo={vi.fn()}
        onExport={vi.fn()}
      />,
    )
    expect(screen.getByText('future-kind')).toBeTruthy()
  })
})

// =============================================================
// batch 258 — 维护工具卡片:重放 / 导出在途时按钮禁用,重放按钮显示「重放中...」
//
// 缺陷形态:两个按钮没有在途状态。重放是基于全部事件日志的批量写,确认框一关教师看不到
// 任何进行中的迹象,再点一次就再弹一次确认、再起一份。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MaintenanceActionsCard } from '../../../../src/renderer/pages/Dashboard/components/MaintenanceActionsCard'

describe('MaintenanceActionsCard — 在途状态', () => {
  it('默认两个按钮可点;点重放弹确认,确认后才调 onReplay', () => {
    const onReplay = vi.fn()
    const onExportHtml = vi.fn()
    render(<MaintenanceActionsCard onReplay={onReplay} onExportHtml={onExportHtml} />)
    const replay = screen.getByRole('button', { name: '重放排名' })
    const exportBtn = screen.getByRole('button', { name: '导出 HTML 仪表盘' })
    expect((replay as HTMLButtonElement).disabled).toBe(false)
    expect((exportBtn as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(replay)
    expect(onReplay).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '开始重放' }))
    expect(onReplay).toHaveBeenCalledTimes(1)
    fireEvent.click(exportBtn)
    expect(onExportHtml).toHaveBeenCalledTimes(1)
  })

  it('重放在途:两个按钮都禁用,重放按钮写着「重放中...」,点了没反应', () => {
    const onReplay = vi.fn()
    const onExportHtml = vi.fn()
    render(<MaintenanceActionsCard onReplay={onReplay} onExportHtml={onExportHtml} replayRunning />)
    const replay = screen.getByRole('button', { name: '重放中...' }) as HTMLButtonElement
    const exportBtn = screen.getByRole('button', { name: '导出 HTML 仪表盘' }) as HTMLButtonElement
    expect(replay.disabled).toBe(true)
    expect(exportBtn.disabled).toBe(true)
    expect(replay.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(replay)
    fireEvent.click(exportBtn)
    expect(onReplay).not.toHaveBeenCalled()
    expect(onExportHtml).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('导出在途:导出按钮禁用并标 aria-busy;重放也一并禁用(两边读写的是同一份聚合数据)', () => {
    const onReplay = vi.fn()
    render(<MaintenanceActionsCard onReplay={onReplay} onExportHtml={vi.fn()} exportRunning />)
    const exportBtn = screen.getByRole('button', { name: '导出 HTML 仪表盘' }) as HTMLButtonElement
    const replay = screen.getByRole('button', { name: '重放排名' }) as HTMLButtonElement
    expect(exportBtn.disabled).toBe(true)
    expect(exportBtn.getAttribute('aria-busy')).toBe('true')
    expect(replay.disabled).toBe(true)
  })
})

// 接线(源码级):DashboardPage 整页渲染代价高;两个在途标志必须真的接到卡片上,否则上面的禁用是摆设
describe('DashboardPage → MaintenanceActionsCard 接线', () => {
  it('把 replayRunning / exportRunning 传给卡片', () => {
    const src = readFileSync(
      join(import.meta.dirname, '../../../../src/renderer/pages/Dashboard/DashboardPage.tsx'),
      'utf8',
    )
    const card = src.slice(src.indexOf('<MaintenanceActionsCard'), src.indexOf('/>', src.indexOf('<MaintenanceActionsCard')))
    expect(card).toContain('replayRunning={replayRunning}')
    expect(card).toContain('exportRunning={exportRunning}')
  })
})

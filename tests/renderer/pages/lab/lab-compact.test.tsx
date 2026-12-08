// =============================================================
// LabPage — 紧凑布局 (ADR 0015)
// 覆盖: 手机上房间导航不占页面宽度, 收进「切换房间」抽屉 (里面是同一个导航组件),
//       页头多一个搜索框; 桌面布局导航常驻、没有这个入口;
//       没有房间 (空台账) 时不出这个入口
// =============================================================

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabData } from '../../../../src/shared/api/lab'

const layout = vi.hoisted(() => ({ compact: true }))
vi.mock('../../../../src/renderer/hooks/useCompactLayout', () => ({
  useCompactLayout: () => layout.compact,
}))

const fixture: LabData = {
  schemaVersion: 1,
  revision: 4,
  buildings: [{ id: 'b1', name: '实验楼', floors: ['f1'] }],
  floors: [{ id: 'f1', buildingId: 'b1', name: '2F', order: 2 }],
  rooms: [
    { id: 'r1', floorId: 'f1', name: '化学实验室', width: 9, depth: 7, unitIds: ['u1'], experimentIds: ['e1'], sourceIds: [] },
    { id: 'r2', floorId: 'f1', name: '物理实验室', width: 9, depth: 7, unitIds: [], experimentIds: [], sourceIds: [] },
  ],
  units: [{
    id: 'u1', roomId: 'r1', code: 'C-01', name: '药品柜', category: 'cabinet', kind: 'cabinet',
    x: 1, y: 1, width: 1.2, depth: 0.5, height: 2, missingFields: [], status: 'complete',
    layers: [{ id: 'l1', name: '第一层', order: 1, items: [
      { id: 'i1', name: '烧杯', spec: '250mL', quantity: 12, unit: '个', status: 'ok', note: '', standardRefs: [] },
    ] }],
  }],
  experiments: [{ id: 'e1', name: '二氧化碳制取', tag: '初中', needs: [{ name: '烧杯', quantity: 20 }] }],
  sources: [], standardRefs: [], changes: [],
}
const empty: LabData = { ...fixture, buildings: [], floors: [], rooms: [], units: [], experiments: [] }

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  applications: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    lab: {
      get: mocks.get,
      applications: mocks.applications,
      onApplicationsChanged: () => () => {},
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { LabPage } from '../../../../src/renderer/pages/Lab/LabPage'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.get.mockResolvedValue({ success: true, data: fixture })
  mocks.applications.mockResolvedValue({ success: true, data: [] })
})
afterEach(cleanup)

/** 台账到位后默认选中第一个房间 (与桌面同一套默认值): 等页头按钮显示出当前房间再操作, 不抢在默认值落下之前 */
async function settledTrigger(): Promise<HTMLElement> {
  const trigger = await screen.findByTestId('lab-open-navigator')
  await waitFor(() => expect(trigger.textContent).toContain('化学实验室'))
  return trigger
}

describe('LabPage 紧凑布局', () => {
  it('导航收进抽屉: 点「切换房间」打开, 里面是同一个导航; 点另一个房间即关, 页头显示新房间', async () => {
    layout.compact = true
    render(<LabPage />)
    const trigger = await settledTrigger()
    // 抽屉没开的时候页面上没有导航: 另一个房间的名字不出现, 页头按钮上是当前房间
    expect(screen.queryByText('物理实验室')).toBeNull()
    expect(screen.queryByTestId('lab-navigator-sheet')).toBeNull()
    expect(screen.getByTestId('lab-compact-search')).toBeTruthy()

    fireEvent.click(trigger)
    const sheet = screen.getByTestId('lab-navigator-sheet')
    expect(within(sheet).getByRole('button', { name: /物理实验室/ })).toBeTruthy()

    fireEvent.click(within(sheet).getByRole('button', { name: /物理实验室/ }))
    await waitFor(() => expect(screen.queryByTestId('lab-navigator-sheet')).toBeNull())
    expect(screen.getByTestId('lab-open-navigator').textContent).toContain('物理实验室')
  })

  it('抽屉的返回键只是收起, 不改选中的房间', async () => {
    layout.compact = true
    render(<LabPage />)
    fireEvent.click(await settledTrigger())
    fireEvent.click(within(screen.getByTestId('lab-navigator-sheet')).getByTestId('sheet-back'))
    await waitFor(() => expect(screen.queryByTestId('lab-navigator-sheet')).toBeNull())
    expect(screen.getByTestId('lab-open-navigator').textContent).toContain('化学实验室')
  })

  it('空台账 (没有房间) 时没有这个入口', async () => {
    layout.compact = true
    mocks.get.mockResolvedValue({ success: true, data: empty })
    render(<LabPage />)
    // 等空状态的卡片画出来再断言:已建好但没有房间的台账没有「初始化台账」按钮,不能拿它当就绪信号。
    // 入口与卡片同一帧落定,所以三件事并进同一个 waitFor。
    await waitFor(() => {
      expect(screen.getByText('实验室台账还是空的')).toBeTruthy()
      expect(screen.queryByTestId('lab-open-navigator')).toBeNull()
      expect(screen.queryByTestId('lab-compact-search')).toBeNull()
    })
  })

  it('还没初始化时也没有这个入口, 只有「初始化台账」', async () => {
    layout.compact = true
    mocks.get.mockResolvedValue({ success: false, code: 'ledger_missing', error: '台账不存在' })
    render(<LabPage />)
    await waitFor(() => {
      expect(screen.getByText('实验室台账还没初始化')).toBeTruthy()
      expect(screen.getByRole('button', { name: '初始化台账' })).toBeTruthy()
      expect(screen.queryByTestId('lab-open-navigator')).toBeNull()
      expect(screen.queryByTestId('lab-compact-search')).toBeNull()
    })
  })
})

describe('LabPage 桌面布局不受影响', () => {
  it('导航常驻在页面上, 没有「切换房间」入口与搜索框', async () => {
    layout.compact = false
    render(<LabPage />)
    await screen.findAllByText('化学实验室')
    expect(screen.getAllByText('物理实验室').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('lab-open-navigator')).toBeNull()
    expect(screen.queryByTestId('lab-compact-search')).toBeNull()
    expect(screen.queryByTestId('lab-navigator-sheet')).toBeNull()
  })
})

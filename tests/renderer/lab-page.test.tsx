import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabData, LabImportPlan, LabImportPreview } from '../../src/shared/api/lab'

const fixture: LabData = {
  schemaVersion: 1,
  revision: 4,
  buildings: [{ id: 'b1', name: '实验楼', floors: ['f1'] }],
  floors: [{ id: 'f1', buildingId: 'b1', name: '2F', order: 2 }],
  rooms: [{ id: 'r1', floorId: 'f1', name: '化学实验室', width: 9, depth: 7, unitIds: ['u1'], experimentIds: ['e1'], sourceIds: [] }],
  units: [{
    id: 'u1', roomId: 'r1', code: 'C-01', name: '药品柜', category: 'cabinet', kind: 'cabinet',
    x: 1, y: 1, width: 1.2, depth: 0.5, height: 2, missingFields: [], status: 'complete',
    layers: [{ id: 'l1', name: '第一层', order: 1, items: [
      { id: 'i1', name: '烧杯', spec: '250mL', quantity: 12, unit: '个', status: 'ok', note: '', standardRefs: [] },
      { id: 'i2', name: '铁架台', spec: '', quantity: 2, unit: '个', status: 'ok', note: '', standardRefs: [] },
    ] }],
  }],
  experiments: [{ id: 'e1', name: '二氧化碳制取', tag: '初中', needs: [{ name: '烧杯', quantity: 20 }] }],
  sources: [], standardRefs: [], changes: [],
}

const plan: LabImportPlan = {
  planId: 'plan-1', baseRevision: 4, operations: [{ op: 'upsert', entity: 'unit', id: 'u1' }], data: fixture,
}
const preview: LabImportPreview = { status: 'preview', plan, message: '预览未写入' }
const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  get: vi.fn(),
  upsertItem: vi.fn(),
  itemDelete: vi.fn(),
  checkExperiment: vi.fn(),
  importPreview: vi.fn(),
  importApply: vi.fn(),
  changes: vi.fn(),
  undo: vi.fn(),
  exportLedger: vi.fn(),
  applications: vi.fn(),
  applicationDecide: vi.fn(),
  applicationDelete: vi.fn(),
  applyShare: vi.fn(),
  onApplicationsChanged: vi.fn(() => () => {}),
  pickFile: vi.fn(),
  saveAs: vi.fn(),
}))

vi.mock('../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ lab: mocks }),
}))
vi.mock('../../src/renderer/lib/dialog', () => ({
  pickFile: mocks.pickFile,
  saveAs: mocks.saveAs,
}))
vi.mock('../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { LabPage } from '../../src/renderer/pages/Lab/LabPage'

describe('LabPage M1', () => {
  beforeEach(() => {
    // 实验申请面板:默认没有申请;分享入口要 native-device 能力,这里的用例都不授予
    mocks.applications.mockResolvedValue({ success: true, data: [] })
    vi.clearAllMocks()
    mocks.init.mockResolvedValue({ success: true, data: { status: 'initialized', revision: 0 } })
    mocks.get.mockResolvedValue({ success: true, data: fixture })
    mocks.upsertItem.mockResolvedValue({ success: true, data: {} })
    mocks.itemDelete.mockResolvedValue({ success: true, data: {} })
    mocks.checkExperiment.mockResolvedValue({
      success: true,
      data: {
        status: 'checked', experimentId: 'e1', ready: false,
        requirements: [{ name: '烧杯', spec: '', required: 20, available: 12, missing: 8, unit: '个', mixedUnits: false, itemIds: ['i1'] }],
        shortages: [{ name: '烧杯', spec: '', required: 20, available: 12, missing: 8, unit: '个', mixedUnits: false, itemIds: ['i1'] }],
      },
    })
    mocks.importPreview.mockResolvedValue({ success: true, data: preview })
    mocks.importApply.mockResolvedValue({ success: true, data: { status: 'applied', operations: 1, revision: 5 } })
    mocks.changes.mockResolvedValue({
      success: true,
      data: {
        status: 'listed',
        revision: 4,
        total: 1,
        changes: [
          {
            id: 'chg_1',
            kind: 'item-upsert',
            operator: 'teacher',
            timestamp: '2026-12-04T00:00:00Z',
            baseRevision: 3,
            resultRevision: 4,
            undoneBy: null,
          },
        ],
      },
    })
    mocks.undo.mockResolvedValue({
      success: true,
      data: { status: 'undone', changeId: 'chg_2', undoneChangeId: 'chg_1', revision: 5 },
    })
    mocks.exportLedger.mockResolvedValue({
      success: true,
      data: { status: 'exported', path: 'C:\\out\\lab.json', revision: 4 },
    })
    mocks.pickFile.mockResolvedValue('C:\\eaa-data\\lab-imports\\source.json')
    mocks.saveAs.mockResolvedValue('C:\\out\\lab.json')
  })

  it('台账已建好但没有房间：只给导入指引，不再出现「初始化台账」', async () => {
    // 已经初始化过的空台账与「还没初始化」长得一样(房间都是空的)。对它再点初始化,
    // CLI 按约定拒绝覆盖(os error 183)——所以这时不能给按钮。
    mocks.get.mockResolvedValue({
      success: true,
      data: { ...fixture, revision: 0, buildings: [], floors: [], rooms: [], units: [], experiments: [] },
    })
    render(<LabPage />)
    // 标题出现的那一帧,按钮在不在就已经定了:两个断言并进同一个 waitFor
    await waitFor(() => {
      expect(screen.getByText('实验室台账还是空的')).toBeTruthy()
      expect(screen.queryByRole('button', { name: '初始化台账' })).toBeNull()
    })
    expect(screen.getByText('尚未预览导入内容')).toBeTruthy()
    expect(mocks.init).not.toHaveBeenCalled()
  })

  it('台账还没初始化：不报红，显示初始化按钮，点击后刷新出房间', async () => {
    mocks.get.mockResolvedValueOnce({
      success: false,
      code: 'ledger_missing',
      error: '错误: Validation failed: 台账不存在: C:\\eaa-data\\lab\\lab.json；请先运行 eaa lab init',
    })
    render(<LabPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '初始化台账' })).toBeTruthy()
      expect(screen.getByText('实验室台账还没初始化')).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: '初始化台账' }))
    await waitFor(() => expect(mocks.init).toHaveBeenCalledWith(true))
    await waitFor(() => {
      expect(screen.getAllByText('化学实验室').length).toBeGreaterThan(0)
      expect(screen.queryByRole('button', { name: '初始化台账' })).toBeNull()
    })
  })

  it('渲染楼层、房间、柜体、分层器材与实验空态', async () => {
    render(<LabPage />)
    expect((await screen.findAllByText('化学实验室')).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /2F/ })).toBeTruthy()
    expect(screen.getByText('C-01')).toBeTruthy()
    expect(screen.getByText('烧杯')).toBeTruthy()
    expect(screen.getByText('第一层')).toBeTruthy()
    expect(screen.getByLabelText('选择实验')).toBeTruthy()
    expect(mocks.get).toHaveBeenCalledWith({ forceRefresh: true })
  })

  it('搜索按器材名称过滤，并显示无匹配状态', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.change(screen.getByLabelText('搜索房间、器材或规格'), { target: { value: '铁架' } })
    // 命中同时出现在「全台账命中」列表与当前柜体面板里
    expect(screen.getAllByText('铁架台')).toHaveLength(2)
    expect(screen.getByText('全台账命中 1 条')).toBeTruthy()
    expect(screen.queryByText('烧杯')).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索房间、器材或规格'), { target: { value: '不存在的器材' } })
    expect(screen.getByText('当前柜体没有匹配的器材')).toBeTruthy()
    expect(screen.getByText('全台账没有匹配的器材')).toBeTruthy()
  })

  it('新增器材提交带 confirmed:true，保存后刷新持久化数据', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.click(screen.getByRole('button', { name: '新增器材' }))
    fireEvent.change(await screen.findByLabelText('名称'), { target: { value: '试管' } })
    fireEvent.change(await screen.findByLabelText('数量'), { target: { value: '24' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(mocks.upsertItem).toHaveBeenCalledTimes(1))
    expect(mocks.upsertItem).toHaveBeenCalledWith({
      unitId: 'u1', confirmed: true,
      item: expect.objectContaining({ name: '试管', quantity: 24, unit: '个', status: 'ok' }),
    })
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2))
  })

  it('删除先二次确认，取消不调用 IPC', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.click(screen.getByRole('button', { name: '删除 烧杯' }))
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText(/确定删除/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(mocks.itemDelete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '删除 烧杯' }))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => expect(mocks.itemDelete).toHaveBeenCalledWith({ unitId: 'u1', itemId: 'i1', confirmed: true }))
  })

  it('实验核对显示缺口，不调用 AI', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.click(screen.getByRole('button', { name: '核对缺口' }))
    expect(await screen.findByText('发现 1 项缺口')).toBeTruthy()
    expect(screen.getByText('缺 8')).toBeTruthy()
    expect(mocks.checkExperiment).toHaveBeenCalledWith('e1')
  })

  it('JSON 导入先预览再显式应用', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.click(screen.getByRole('button', { name: '选择文件并预览' }))
    expect(await screen.findByText('1 项变更 · 基于版本 4')).toBeTruthy()
    expect(mocks.importPreview).toHaveBeenCalledWith('C:\\eaa-data\\lab-imports\\source.json')
    expect(mocks.importApply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '应用导入' }))
    await waitFor(() => expect(mocks.importApply).toHaveBeenCalledWith({ plan, confirmed: true }))
    expect(await screen.findByText('尚未预览导入内容')).toBeTruthy()
  })

  it('空台账显示引导，加载失败显示错误与重试', async () => {
    mocks.get.mockResolvedValueOnce({
      success: true,
      data: { ...fixture, revision: 0, buildings: [], floors: [], rooms: [], units: [], experiments: [] },
    })
    const { unmount } = render(<LabPage />)
    expect(await screen.findByText('实验室台账还是空的')).toBeTruthy()
    expect(screen.getByText('尚未预览导入内容')).toBeTruthy()
    unmount()

    mocks.get.mockResolvedValueOnce({ success: false, error: '台账损坏' })
    render(<LabPage />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('台账损坏')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
  })

  it('写操作未落定前禁用重复提交', async () => {
    let resolve!: (value: unknown) => void
    mocks.upsertItem.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.click(screen.getByRole('button', { name: '新增器材' }))
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '试管' } })
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    fireEvent.click(save)
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(mocks.upsertItem).toHaveBeenCalledTimes(1)
    await act(async () => resolve({ success: true, data: {} }))
  })

  it('历史列表走 lab:changes，撤销需二次确认并带 confirmed:true', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    expect(mocks.changes).toHaveBeenCalledWith({ limit: 50 })
    expect(screen.getByTestId('lab-change-chg_1')).toBeTruthy()

    fireEvent.click(screen.getByTestId('lab-undo'))
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText(/确定撤销/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(mocks.undo).toHaveBeenCalledWith({ changeId: 'chg_1', confirmed: true }),
    )
  })

  it('导出先弹保存对话框，再以选定路径调用 exportLedger', async () => {
    render(<LabPage />)
    await screen.findByText('烧杯')
    fireEvent.click(screen.getByTestId('lab-export'))
    await waitFor(() => expect(mocks.saveAs).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(mocks.exportLedger).toHaveBeenCalledWith({
        targetPath: 'C:\\out\\lab.json',
        confirmed: true,
      }),
    )
  })

  it('历史拉取失败不影响主数据', async () => {
    mocks.changes.mockRejectedValueOnce(new Error('changes 不可用'))
    render(<LabPage />)
    expect(await screen.findByText('烧杯')).toBeTruthy()
    expect(screen.getByText('还没有任何变更')).toBeTruthy()
  })
})

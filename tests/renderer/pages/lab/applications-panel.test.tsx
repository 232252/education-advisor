// =============================================================
// ApplicationsPanel — 实验申请面板 + 「分享申请页面」弹层
// 覆盖:待处理列表与角标、通过 / 退回 / 删除都带显式确认、
//       申请变化事件触发刷新、分享入口只在桌面端出现、
//       远程访问没开启时给设置入口、链接是可直接打开的 /apply 链接
// =============================================================

import type { LabApplication } from '@shared/api/lab-applications'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const api = vi.hoisted(() => ({
  applications: vi.fn(),
  applicationDecide: vi.fn(),
  applicationDelete: vi.fn(),
  applyShare: vi.fn(),
  onApplicationsChanged: vi.fn(() => () => {}),
  remoteStatus: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    lab: {
      applications: api.applications,
      applicationDecide: api.applicationDecide,
      applicationDelete: api.applicationDelete,
      applyShare: api.applyShare,
      onApplicationsChanged: api.onApplicationsChanged,
    },
    remoteAccess: { status: api.remoteStatus },
  }),
}))
vi.mock('../../../../src/renderer/components/connection-center/QrCode', () => ({
  QrCode: ({ value }: { value: string }) => (
    <div role="img" aria-label="QR code" data-qr-value={value} />
  ),
}))

import { ApplicationsPanel } from '../../../../src/renderer/pages/Lab/ApplicationsPanel'
import { setWebUiCapabilities } from '../../../../src/renderer/lib/runtime-env'

const HOST_CAPABILITIES = ['public-read', 'business-write', 'host-admin', 'native-device']

function application(overrides: Partial<LabApplication> & { id: string }): LabApplication {
  return {
    applicantName: '测试甲',
    contact: 'teacher-a@example.com',
    useTime: '周四下午',
    className: '八(2)班',
    experimentIds: ['exp-1'],
    experimentNames: ['探究凸透镜成像'],
    extraExperiments: [],
    notes: '',
    status: 'pending',
    createdAt: '2026-12-05T06:00:00.000Z',
    decidedAt: null,
    decideNote: '',
    ...overrides,
  }
}

function renderPanel(): void {
  render(
    <MemoryRouter>
      <ApplicationsPanel />
    </MemoryRouter>,
  )
}

describe('ApplicationsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    act(() => setWebUiCapabilities(HOST_CAPABILITIES))
  })
  afterEach(() => {
    cleanup()
    act(() => setWebUiCapabilities([]))
  })

  it('列出待处理申请与角标;通过 / 退回带 confirmed:true 并移动到对应页签', async () => {
    const first = application({ id: 'apply-1' })
    const second = application({ id: 'apply-2', applicantName: '测试乙', extraExperiments: ['自制电磁铁'] })
    let rows = [first, second]
    api.applications.mockImplementation(async () => ({ success: true, data: rows }))
    api.applicationDecide.mockImplementation(async (params: { id: string; decision: string }) => {
      const decided: LabApplication = {
        ...rows.find((row) => row.id === params.id)!,
        status: params.decision as LabApplication['status'],
        decidedAt: '2026-12-05T07:00:00.000Z',
      }
      rows = rows.map((row) => (row.id === decided.id ? decided : row))
      return { success: true, data: decided }
    })
    renderPanel()

    expect((await screen.findByTestId('lab-applications-pending-count')).textContent).toContain('2')
    expect(screen.getByText('探究凸透镜成像')).toBeTruthy()
    expect(
      within(screen.getByTestId('lab-application-apply-1')).getByText(/teacher-a@example.com/),
    ).toBeTruthy()
    expect(screen.queryByTestId('lab-apply-share')).not.toBeNull()

    fireEvent.click(within(screen.getByTestId('lab-application-apply-1')).getByTestId('lab-application-approve'))
    await waitFor(() =>
      expect(api.applicationDecide).toHaveBeenCalledWith({
        id: 'apply-1',
        decision: 'approved',
        confirmed: true,
      }),
    )
    await waitFor(() => expect(screen.getByTestId('lab-applications-pending-count').textContent).toContain('1'))
    // 通过的那条离开待处理页签
    await waitFor(() => expect(screen.queryByTestId('lab-application-apply-1')).toBeNull())

    fireEvent.click(within(screen.getByTestId('lab-application-apply-2')).getByTestId('lab-application-reject'))
    await waitFor(() =>
      expect(api.applicationDecide).toHaveBeenCalledWith({
        id: 'apply-2',
        decision: 'rejected',
        confirmed: true,
      }),
    )
    await waitFor(() => expect(screen.getByText('还没有待处理的申请')).toBeTruthy())

    fireEvent.click(screen.getByTestId('lab-applications-tab-approved'))
    expect(screen.getByTestId('lab-application-apply-1')).not.toBeNull()
    fireEvent.click(screen.getByTestId('lab-applications-tab-rejected'))
    expect(screen.getByTestId('lab-application-apply-2')).not.toBeNull()
  })

  it('别的端提交 / 审批后,lab:applications:changed 让列表自动跟上', async () => {
    api.applications.mockResolvedValue({ success: true, data: [] })
    renderPanel()
    // 订阅在挂载的 effect 里,列表加载是另一条异步链:「已订阅」不等于「已加载」,两个都要等
    expect(await screen.findByText('还没有待处理的申请')).toBeTruthy()
    await waitFor(() => expect(api.onApplicationsChanged).toHaveBeenCalledTimes(1))

    const listener = api.onApplicationsChanged.mock.calls.at(-1)![0] as (event: unknown) => void
    api.applications.mockResolvedValue({ success: true, data: [application({ id: 'apply-9' })] })
    await act(async () => {
      listener({ reason: 'submitted', id: 'apply-9' })
    })
    expect(await screen.findByTestId('lab-application-apply-9')).not.toBeNull()
  })

  it('删除要二次确认:取消不调用,确认后带 confirmed:true', async () => {
    const target = application({ id: 'apply-1' })
    api.applications.mockResolvedValue({ success: true, data: [target] })
    api.applicationDelete.mockResolvedValue({ success: true, data: { id: 'apply-1' } })
    renderPanel()
    const row = await screen.findByTestId('lab-application-apply-1')
    fireEvent.click(within(row).getByTestId('lab-application-delete'))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(api.applicationDelete).not.toHaveBeenCalled()

    fireEvent.click(within(screen.getByTestId('lab-application-apply-1')).getByTestId('lab-application-delete'))
    const confirm = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirm).getByRole('button', { name: '删除' }))
    await waitFor(() =>
      expect(api.applicationDelete).toHaveBeenCalledWith({ id: 'apply-1', confirmed: true }),
    )
    await waitFor(() => expect(screen.queryByTestId('lab-application-apply-1')).toBeNull())
  })

  it('实验室已关闭:面板里说明原因,不打断台账页其余部分', async () => {
    api.applications.mockResolvedValue({ success: false, error: '实验室已在设置里关闭。' })
    renderPanel()
    expect((await screen.findByTestId('lab-applications-error')).textContent).toContain('实验室已在设置里关闭')
  })

  it('没有 native-device 能力(局域网 / 手机)时不出现分享入口,但照常能审批', async () => {
    act(() => setWebUiCapabilities(['public-read', 'business-write']))
    api.applications.mockResolvedValue({ success: true, data: [application({ id: 'apply-1' })] })
    renderPanel()
    expect(await screen.findByTestId('lab-application-apply-1')).not.toBeNull()
    expect(screen.queryByTestId('lab-apply-share')).toBeNull()
  })

  it('分享:远程访问没开启时说明原因并给设置入口', async () => {
    api.applications.mockResolvedValue({ success: true, data: [] })
    api.remoteStatus.mockResolvedValue({ enabled: false, state: 'disabled' })
    renderPanel()
    fireEvent.click(await screen.findByTestId('lab-apply-share'))
    expect(await screen.findByTestId('lab-apply-remote-off')).not.toBeNull()
    expect(api.applyShare).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '去远程访问设置' })).toBeTruthy()
  })

  it('分享:远程访问在线时生成 <中继>/apply#<载荷> 链接、倒计时与复制按钮', async () => {
    const exp = Math.floor(Date.now() / 1000) + 540
    const payload = { v: 1, relay: 'https://relay.example', deviceId: 'device-1', code: 'apply-one-time', exp }
    api.applications.mockResolvedValue({ success: true, data: [] })
    api.remoteStatus.mockResolvedValue({ enabled: true, state: 'online' })
    api.applyShare.mockResolvedValue({ success: true, data: payload })
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderPanel()
    fireEvent.click(await screen.findByTestId('lab-apply-share'))

    const qr = await screen.findByRole('img', { name: 'QR code' })
    const value = qr.getAttribute('data-qr-value')!
    expect(value).toMatch(/^https:\/\/relay\.example\/apply#/)
    // 载荷原样放在 fragment 里,逐字节可还原;一次性申请码不进二维码以外的任何 DOM 文本
    expect(JSON.parse(Buffer.from(new URL(value).hash.slice(1), 'base64url').toString())).toEqual(payload)
    expect(screen.getByTestId('lab-apply-url').textContent).toBe(value)
    const countdown = screen.getByTestId('lab-apply-countdown').textContent ?? ''
    expect(countdown).toMatch(/二维码 (53\d|540) 秒后失效/)
    expect(countdown).toContain('成功提交一次后作废')

    fireEvent.click(screen.getByTestId('lab-apply-copy'))
    // writeText 被调用发生在 setCopied 之前:要断言的文案和调用并进同一个 waitFor,
    // 等「已调用」之后再同步读文案会在慢调度器下抢在状态提交之前(CI ubuntu 慢调度器步骤红过)
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(value)
      expect(screen.getByTestId('lab-apply-copy').textContent).toContain('已复制')
    })
  })

  it('分享:签发失败时显示原因并可重试', async () => {
    api.applications.mockResolvedValue({ success: true, data: [] })
    api.remoteStatus.mockResolvedValue({ enabled: true, state: 'online' })
    api.applyShare.mockResolvedValueOnce({ success: false, error: 'Remote access is not running' })
    renderPanel()
    fireEvent.click(await screen.findByTestId('lab-apply-share'))
    expect((await screen.findByTestId('lab-apply-error')).textContent).toContain('Remote access is not running')
    api.applyShare.mockResolvedValueOnce({
      success: true,
      data: { v: 1, relay: 'https://relay.example', deviceId: 'device-1', code: 'c', exp: Math.floor(Date.now() / 1000) + 600 },
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('img', { name: 'QR code' })).not.toBeNull()
    expect(api.applyShare).toHaveBeenCalledTimes(2)
  })
})

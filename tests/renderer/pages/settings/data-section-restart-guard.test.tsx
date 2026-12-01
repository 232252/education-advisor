// =============================================================
// batch 92 — 备份恢复后重启不可取消(防内存旧态覆盖恢复数据)
// restoreFromZip 替换磁盘数据后,DB/EAA 等内存态仍是旧数据;
// 原重启 ConfirmDialog 可取消(Esc/遮罩/取消按钮),取消后教师继续
// 使用,内存态写盘会覆盖刚恢复的数据(batch60 只修了 settings 覆盖)。
// 契约:
// ① ConfirmDialog 支持 dismissible=false: 无取消按钮,Esc/遮罩不关闭;
// ② 恢复成功后的重启对话框不可取消,确认即调 sys.restartApp。
// =============================================================

import type { UnifiedSettings } from '@shared/types'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  restoreDialog: vi.fn(),
  restartApp: vi.fn(),
  listAuto: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getAPI: () => ({
    backup: {
      restoreDialog: mocks.restoreDialog,
      listAuto: mocks.listAuto,
      createDialog: vi.fn(async () => ({ canceled: true })),
      deleteAuto: vi.fn(async () => ({ success: true })),
    },
    sys: {
      restartApp: mocks.restartApp,
      factoryReset: vi.fn(async () => ({ success: true })),
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, warning: vi.fn(), info: vi.fn() },
}))

import { ConfirmDialog } from '../../../../src/renderer/components/ConfirmDialog'
import { DataSection } from '../../../../src/renderer/pages/Settings/sections/DataSection'

const settings = {
  backup: { autoBackupCron: '0 3 * * *' },
} as unknown as UnifiedSettings

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = () => {}
  mocks.listAuto.mockResolvedValue({ success: true, data: [] })
  mocks.restoreDialog.mockResolvedValue({ success: true })
  mocks.restartApp.mockResolvedValue({ success: true })
})

describe('ConfirmDialog — dismissible=false 不可取消', () => {
  it('无取消按钮,Esc 与遮罩点击均不触发 onCancel', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const { container } = render(
      <ConfirmDialog
        open
        title="重启应用"
        message="数据已恢复,须重启生效。"
        confirmText="立即重启"
        dismissible={false}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
    // 遮罩(最外层 fixed 容器)点击
    const overlay = container.firstElementChild as HTMLElement
    fireEvent.mouseDown(overlay)
    expect(onCancel).not.toHaveBeenCalled()
    // Enter 仍确认
    fireEvent.keyDown(document, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('默认仍可取消(回归锚)', () => {
    const onCancel = vi.fn()
    render(
      <ConfirmDialog open message="确认?" onConfirm={vi.fn()} onCancel={onCancel} />,
    )
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('DataSection — 恢复后重启引导', () => {
  it('恢复成功: 重启对话框不可取消,确认即重启', async () => {
    render(
      <MemoryRouter>
        <DataSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    // Section 默认折叠,先点开标题
    fireEvent.click(screen.getByText('数据与备份'))
    // 行内恢复按钮(与对话框标题/确认按钮同名,行内是 button 角色)
    fireEvent.click(screen.getAllByRole('button', { name: '从备份恢复' })[0])
    // 危险确认对话框出现,点击对话框内的确认按钮
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '从备份恢复' }))
    await waitFor(() => expect(mocks.restoreDialog).toHaveBeenCalled())
    const restartBtn = await screen.findByText('立即重启')
    // 不可取消: 无取消按钮,Esc 不关闭
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByText('立即重启')).toBeTruthy()
    fireEvent.click(restartBtn)
    await waitFor(() => expect(mocks.restartApp).toHaveBeenCalled())
  })

  it('重启被 capability 拒绝: 保留重启对话框并显示结构化原因', async () => {
    mocks.restartApp.mockRejectedValue(
      Object.assign(new Error('restart denied'), {
        code: 'CAPABILITY_DENIED',
        capability: 'host-admin',
        recoverAction: 'login-with-required-role',
      }),
    )
    render(
      <MemoryRouter>
        <DataSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('数据与备份'))
    fireEvent.click(screen.getAllByRole('button', { name: '从备份恢复' })[0])
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '从备份恢复' }))
    fireEvent.click(await screen.findByText('立即重启'))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    const message = mocks.toastError.mock.calls[0]?.[0] as string
    expect(message).toContain('CAPABILITY_DENIED')
    expect(message).toContain('restart denied')
    expect(screen.getByText('立即重启')).toBeTruthy()
  })

  it('恢复失败/取消: 不弹重启对话框(回归锚)', async () => {
    mocks.restoreDialog.mockResolvedValue({ canceled: true })
    render(
      <MemoryRouter>
        <DataSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('数据与备份'))
    fireEvent.click(screen.getAllByRole('button', { name: '从备份恢复' })[0])
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '从备份恢复' }))
    await waitFor(() => expect(mocks.restoreDialog).toHaveBeenCalled())
    expect(screen.queryByText('立即重启')).toBeNull()
  })
})

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteAccessStatus } from '@shared/remote-protocol'

const api = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  pair: vi.fn(),
  revoke: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({ getAPI: () => ({ remoteAccess: api }) }))
vi.mock('../../../../src/renderer/lib/runtime-env', () => ({ isWebUiRuntime: () => false }))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: { error: vi.fn() } }))
vi.mock('../../../../src/renderer/components/connection-center/QrCode', () => ({
  QrCode: ({ value }: { value: string }) => <div role="img" aria-label="QR code" data-qr-value={value} />,
}))

import { RemoteAccessSection } from '../../../../src/renderer/pages/Settings/sections/RemoteAccessSection'

const status: RemoteAccessStatus = {
  enabled: true,
  state: 'controlled',
  relayUrl: 'https://ea.qdzwwqd.top',
  deviceId: 'device-1',
  pairing: {
    v: 1, relay: 'https://ea.qdzwwqd.top', deviceId: 'device-1', pub: 'pub', eph: 'eph', sig: 'sig', code: 'secret', exp: 1999999999,
  },
  pairingExpiresAt: Date.now() + 60_000,
  controllerEpoch: 7,
  connectionMode: 'turn',
  error: null,
}

describe('RemoteAccessSection', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('二维码直接编码 status.pairing 的 base64url JSON,并展示 epoch 与连接方式', async () => {
    api.status.mockResolvedValue(status)
    render(<RemoteAccessSection enabled relayUrl="" allowRelay onSave={() => {}} />)
    expect(await screen.findByTestId('remote-pairing-qr')).not.toBeNull()
    expect(screen.getByTestId('remote-controller-epoch').textContent).toContain('7')
    expect(screen.getAllByText(/TURN 加密中继/).length).toBeGreaterThan(0)
    const qr = screen.getByRole('img', { name: 'QR code' })
    const payload = JSON.parse(Buffer.from(qr.getAttribute('data-qr-value')!, 'base64url').toString())
    expect(payload).toEqual(status.pairing)
    expect(qr.innerHTML).not.toContain('secret')
    expect(api.status).toHaveBeenCalled()
  })

  it('pairingExpiresAt 按 Unix 毫秒判断,过期后不展示二维码', async () => {
    api.status.mockResolvedValue({ ...status, pairingExpiresAt: Date.now() - 1 })
    render(<RemoteAccessSection enabled relayUrl="" allowRelay onSave={() => {}} />)
    await screen.findByText('正在被控制')
    expect(screen.queryByTestId('remote-pairing-qr')).toBeNull()
  })

  it('非法或缺失 status.state 时显示 —，不因自动 mock 响应崩溃', async () => {
    api.status.mockResolvedValue({ success: true, data: [] })
    render(<RemoteAccessSection enabled relayUrl="" allowRelay onSave={() => {}} />)
    await waitFor(() => expect(api.status).toHaveBeenCalled())
    expect(screen.getByTestId('remote-status').textContent).toContain('—')
    expect(screen.queryByText('BOUNDARY')).toBeNull()
  })

  it('非法 connectionMode 时连接方式显示 —', async () => {
    api.status.mockResolvedValue({ ...status, connectionMode: 'unexpected' })
    render(<RemoteAccessSection enabled relayUrl="" allowRelay onSave={() => {}} />)
    await screen.findByText('正在被控制')
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })

  it('明示服务端可读页面/文件和单控制者挤占规则', () => {
    api.status.mockResolvedValue({ ...status, state: 'disabled', pairing: null, controllerEpoch: null, connectionMode: 'offline' })
    render(<RemoteAccessSection enabled={false} relayUrl="https://ea.qdzwwqd.top" allowRelay onSave={() => {}} />)
    expect(screen.getByTestId('remote-privacy').textContent).toMatch(/服务端可读取/)
    expect(screen.getByTestId('remote-privacy').textContent).toMatch(/只有一个控制者/)
    expect(screen.getByTestId('remote-privacy').textContent).toMatch(/挤掉旧控制者/)
    expect((screen.getByLabelText('中继服务地址') as HTMLInputElement).value).toBe('https://ea.qdzwwqd.top')
    expect((screen.getByRole('button', { name: '开始远程访问' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('开始、生成二维码、一键断开与停止调用对应 IPC API', async () => {
    api.status.mockResolvedValue({ ...status, state: 'online', pairing: null, controllerEpoch: null })
    api.start.mockResolvedValue(status)
    api.pair.mockResolvedValue(status)
    api.revoke.mockResolvedValue({ ...status, controllerEpoch: null })
    api.stop.mockResolvedValue({ ...status, state: 'disabled', pairing: null })
    render(<RemoteAccessSection enabled relayUrl="https://ea.qdzwwqd.top" allowRelay onSave={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '开始远程访问' }))
    expect(api.start).toHaveBeenCalledTimes(1)
    await waitFor(() => expect((screen.getByRole('button', { name: '生成配对二维码' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '生成配对二维码' }))
    expect(api.pair).toHaveBeenCalledTimes(1)
    await waitFor(() => expect((screen.getByRole('button', { name: '一键断开当前控制者' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '一键断开当前控制者' }))
    expect(api.revoke).toHaveBeenCalledTimes(1)
    await waitFor(() => expect((screen.getByRole('button', { name: '停止远程访问' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '停止远程访问' }))
    expect(api.stop).toHaveBeenCalledTimes(1)
  })
})

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteAccessKeyStatus, RemoteAccessStatus } from '@shared/remote-protocol'

const api = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  pair: vi.fn(),
  revoke: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  keyCreate: vi.fn(),
  keyShow: vi.fn(),
  keyRevoke: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({ getAPI: () => ({ remoteAccess: api }) }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast }))
vi.mock('../../../../src/renderer/components/connection-center/QrCode', () => ({
  QrCode: ({ value }: { value: string }) => <div role="img" aria-label="QR code" data-qr-value={value} />,
}))

import { setWebUiCapabilities, setWebUiRuntime } from '../../../../src/renderer/lib/runtime-env'
import { RemoteAccessSection } from '../../../../src/renderer/pages/Settings/sections/RemoteAccessSection'

/** 桌面主窗口连上内部 Host 后 hello 里宣告的能力(Host 策略:remote:* 是 native-device)。 */
const HOST_CAPABILITIES = ['public-read', 'business-write', 'host-admin', 'native-device']

function grant(...capabilities: string[]): void {
  act(() => setWebUiCapabilities(capabilities))
}

const NO_KEY: RemoteAccessKeyStatus = {
  present: false,
  relaySupported: null,
  createdAt: null,
  lastUsedAt: null,
}

/** 访问钥匙的载荷:没有 exp(长期有效),kind 标明是钥匙。 */
const keyPayload = {
  v: 1,
  relay: 'https://ea.qdzwwqd.top',
  deviceId: 'device-1',
  pub: 'pub',
  eph: 'eph',
  sig: 'sig',
  code: 'key-secret',
  kind: 'key',
}

/** 已生成访问钥匙(2026-12-05 生成,还没用过);partial 里给了 accessKey 就以它为准。 */
function withKey(partial: Partial<RemoteAccessStatus> = {}): RemoteAccessStatus {
  const { accessKey, ...rest } = partial
  return {
    ...status,
    ...rest,
    accessKey: accessKey ?? {
      present: true,
      relaySupported: true,
      createdAt: Date.parse('2026-12-05T10:00:00+08:00'),
      lastUsedAt: null,
    },
  }
}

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
  relayAuth: 'off',
  account: null,
  authIssue: null,
  accessKey: NO_KEY,
  controllerViaKey: false,
}

describe('RemoteAccessSection', () => {
  beforeEach(() => {
    // W3 之后桌面主窗口也走同一条 Web 桥:isWebUiRuntime() 在桌面里同样为真。
    act(() => setWebUiRuntime(true))
    grant(...HOST_CAPABILITIES)
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    grant()
  })

  it('桌面(isWebUiRuntime 为真但持有 native-device 能力)渲染远程访问分区并轮询状态', async () => {
    api.status.mockResolvedValue({ ...status, state: 'disabled', pairing: null, controllerEpoch: null, connectionMode: 'offline' })
    render(<RemoteAccessSection enabled={false} selfHosted relayUrl="https://ea.qdzwwqd.top" allowRelay onSave={() => {}} />)
    expect(screen.getByTestId('remote-access-section')).not.toBeNull()
    await waitFor(() => expect(api.status).toHaveBeenCalled())
  })

  it('手机 / 局域网浏览器没有 native-device 能力时不渲染,也不轮询', async () => {
    grant('public-read', 'business-write', 'host-admin')
    api.status.mockResolvedValue(status)
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByTestId('remote-access-section')).toBeNull()
    expect(api.status).not.toHaveBeenCalled()
  })

  it('能力位晚于首屏到达(hello 在挂载之后)时分区也会出现', async () => {
    grant()
    api.status.mockResolvedValue({ ...status, state: 'disabled', pairing: null, controllerEpoch: null, connectionMode: 'offline' })
    render(<RemoteAccessSection enabled={false} selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    expect(screen.queryByTestId('remote-access-section')).toBeNull()
    grant(...HOST_CAPABILITIES)
    expect(await screen.findByTestId('remote-access-section')).not.toBeNull()
  })

  it('二维码内容是 <中继>/pair#<载荷> 链接(手机相机可直接打开)，并展示 epoch 与连接方式', async () => {
    api.status.mockResolvedValue(status)
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    expect(await screen.findByTestId('remote-pairing-qr')).not.toBeNull()
    expect(screen.getByTestId('remote-controller-epoch').textContent).toContain('7')
    expect(screen.getAllByText(/TURN 加密中继/).length).toBeGreaterThan(0)
    const qr = screen.getByRole('img', { name: 'QR code' })
    const value = qr.getAttribute('data-qr-value')!
    expect(value).toMatch(/^https:\/\/ea\.qdzwwqd\.top\/pair#/)
    // 载荷原样放在 fragment 里,逐字节可还原;一次性配对码不进二维码以外的任何地方。
    const payload = JSON.parse(Buffer.from(new URL(value).hash.slice(1), 'base64url').toString())
    expect(payload).toEqual(status.pairing)
    expect(qr.innerHTML).not.toContain('secret')
    expect(api.status).toHaveBeenCalled()
  })

  it('二维码下方显示剩余有效秒数', async () => {
    api.status.mockResolvedValue({ ...status, pairingExpiresAt: Date.now() + 59_400 })
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    expect(await screen.findByTestId('remote-pairing-countdown')).not.toBeNull()
    const text = screen.getByTestId('remote-pairing-countdown').textContent ?? ''
    expect(text).toMatch(/^二维码 (59|60) 秒后失效/)
  })

  it('自部署开关关着:显示官方中继地址，不出地址输入框，开关写回 general.remoteRelaySelfHosted', async () => {
    api.status.mockResolvedValue({ ...status, state: 'disabled' })
    const onSave = vi.fn()
    render(
      <RemoteAccessSection
        enabled={false}
        selfHosted={false}
        relayUrl="https://my-relay.example"
        allowRelay
        onSave={onSave}
      />,
    )
    // 设置里残留的自填地址不显示:关着时它不生效。
    expect(screen.queryByLabelText('中继服务地址')).toBeNull()
    expect((await screen.findByTestId('remote-relay-official')).textContent).toBe(
      'https://ea.qdzwwqd.top',
    )
    const toggle = screen.getByRole('switch', { name: '自部署中继' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(onSave).toHaveBeenCalledWith('general.remoteRelaySelfHosted', true)
  })

  it('自部署开关开着:才出现中继地址输入框，失焦时把合法地址写回', async () => {
    api.status.mockResolvedValue({ ...status, state: 'disabled' })
    const onSave = vi.fn()
    render(
      <RemoteAccessSection enabled selfHosted relayUrl="https://my-relay.example" allowRelay onSave={onSave} />,
    )
    const input = screen.getByLabelText('中继服务地址') as HTMLInputElement
    expect(input.value).toBe('https://my-relay.example')
    expect(screen.queryByTestId('remote-relay-official')).toBeNull()
    expect((screen.getByRole('switch', { name: '自部署中继' }) as HTMLElement).getAttribute('aria-checked')).toBe('true')

    fireEvent.change(input, { target: { value: 'https://new-relay.example/' } })
    fireEvent.blur(input)
    expect(onSave).toHaveBeenCalledWith('general.remoteRelayUrl', 'https://new-relay.example')

    fireEvent.change(input, { target: { value: 'http://plain.example' } })
    fireEvent.blur(input)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('请输入有效的 HTTPS 中继地址').length).toBeGreaterThan(0)
    expect((screen.getByRole('button', { name: '开始远程访问' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('pairingExpiresAt 按 Unix 毫秒判断,过期后不展示二维码', async () => {
    api.status.mockResolvedValue({ ...status, pairingExpiresAt: Date.now() - 1 })
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    await screen.findByText('正在被控制')
    expect(screen.queryByTestId('remote-pairing-qr')).toBeNull()
  })

  it('非法或缺失 status.state 时显示 —，不因自动 mock 响应崩溃', async () => {
    api.status.mockResolvedValue({ success: true, data: [] })
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    await waitFor(() => expect(api.status).toHaveBeenCalled())
    expect(screen.getByTestId('remote-status').textContent).toContain('—')
    expect(screen.queryByText('BOUNDARY')).toBeNull()
  })

  it('非法 connectionMode 时连接方式显示 —', async () => {
    api.status.mockResolvedValue({ ...status, connectionMode: 'unexpected' })
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    await screen.findByText('正在被控制')
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })

  it('明示服务端可读页面/文件和单控制者挤占规则', async () => {
    api.status.mockResolvedValue({ ...status, state: 'disabled', pairing: null, controllerEpoch: null, connectionMode: 'offline' })
    render(<RemoteAccessSection enabled={false} selfHosted relayUrl="https://ea.qdzwwqd.top" allowRelay onSave={() => {}} />)
    await waitFor(() => expect(api.status).toHaveBeenCalled())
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
    render(<RemoteAccessSection enabled selfHosted relayUrl="https://ea.qdzwwqd.top" allowRelay onSave={() => {}} />)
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

  const needsLogin = {
    ...status,
    state: 'error',
    pairing: null,
    pairingExpiresAt: null,
    controllerEpoch: null,
    connectionMode: 'offline',
    relayAuth: 'required',
    account: null,
    authIssue: 'login-required',
    error: '中继已开启账号登录：请先在「设置 → 远程访问 → 中继账号」里登录。',
  } as const

  it('中继要求登录:出现「中继账号」小节,提示用本地化文案而不是主进程的原始错误', async () => {
    api.status.mockResolvedValue(needsLogin)
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    expect(await screen.findByTestId('remote-account')).not.toBeNull()
    // 账号行与远程状态行都给这条提示
    expect(screen.getAllByText(/这个中继需要登录/).length).toBeGreaterThan(0)
    expect(screen.queryByText(needsLogin.error)).toBeNull()
    // 没填完账号口令前不能提交
    expect((screen.getByRole('button', { name: '登录并保存' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('与中继断开、正在重连:状态说明是中文提示,不摆主进程转来的原始英文报错', async () => {
    api.status.mockResolvedValue({
      ...status,
      state: 'online',
      pairing: null,
      pairingExpiresAt: null,
      controllerEpoch: null,
      connectionMode: 'offline',
      error: 'failed to ping: use of closed network connection',
    })
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    expect(await screen.findByText(/正在自动重连/)).toBeTruthy()
    expect(screen.queryByText(/failed to ping/)).toBeNull()
  })

  it('中继没开登录或还没探测过:不出现账号小节', async () => {
    api.status.mockResolvedValue({ ...status, state: 'disabled', relayAuth: 'unknown' })
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    await waitFor(() => expect(api.status).toHaveBeenCalled())
    expect(screen.queryByTestId('remote-account')).toBeNull()
  })

  it('登录并保存:账号与口令交给主进程校验,不经设置保存;成功后显示已登录并可退出', async () => {
    const signedIn = { ...status, relayAuth: 'required', account: 'teacher', authIssue: null }
    api.status.mockResolvedValueOnce(needsLogin).mockResolvedValue(signedIn)
    api.login.mockResolvedValue(signedIn)
    const onSave = vi.fn()
    render(
      <RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={onSave} />,
    )
    const submit = (await screen.findByRole('button', {
      name: '登录并保存',
    })) as HTMLButtonElement
    fireEvent.change(screen.getByLabelText('中继账号'), { target: { value: ' teacher ' } })
    const password = screen.getByLabelText('密码') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'correct horse battery' } })
    expect(submit.disabled).toBe(false)

    fireEvent.click(submit)
    await waitFor(() => expect(api.login).toHaveBeenCalledWith('teacher', 'correct horse battery'))
    expect((await screen.findByTestId('remote-account-name')).textContent).toContain('teacher')
    // 口令提交后立刻从输入框清掉;设置保存路径上从未出现账号口令
    expect(password.value).toBe('')
    expect(onSave).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    expect(api.logout).toHaveBeenCalledTimes(1)
  })

  it('口令不足 8 字节时不能提交;密码错误时提示不正确并保留账号名供重试', async () => {
    const rejected = { ...needsLogin, account: 'teacher', authIssue: 'invalid-credentials' }
    api.status.mockResolvedValueOnce(needsLogin).mockResolvedValue(rejected)
    api.login.mockRejectedValue(new Error('中继账号或密码不正确，请重新登录。'))
    render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
    await screen.findByTestId('remote-account')
    fireEvent.change(screen.getByLabelText('中继账号'), { target: { value: 'teacher' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'short' } })
    expect((screen.getByRole('button', { name: '登录并保存' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'wrong-password' } })
    fireEvent.click(screen.getByRole('button', { name: '登录并保存' }))
    await waitFor(() => expect(api.login).toHaveBeenCalledWith('teacher', 'wrong-password'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('中继账号或密码不正确，请重新登录。'))
    await waitFor(() =>
      expect(screen.getAllByText(/中继账号或密码不正确/).length).toBeGreaterThan(0),
    )
    expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('中继账号') as HTMLInputElement).value).toBe('teacher')
  })

  describe('访问钥匙', () => {
    it('还没生成:说明用途,点「生成访问钥匙」后出示二维码(同一个配对页,没有倒计时)', async () => {
      let current: RemoteAccessStatus = { ...status, state: 'online', pairing: null, pairingExpiresAt: null }
      api.status.mockImplementation(async () => current)
      api.keyCreate.mockImplementation(async () => {
        current = withKey({ state: 'online', pairing: null, pairingExpiresAt: null })
        return current
      })
      api.keyShow.mockResolvedValue(keyPayload)
      render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
      await screen.findByTestId('remote-key')
      // 用途写在这一行的说明里(SettingRow 的 description)
      expect(screen.getByTestId('remote-access-section').textContent).toContain('不用再扫码')
      expect(screen.queryByTestId('remote-key-usage')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '生成访问钥匙' }))
      await waitFor(() => expect(api.keyCreate).toHaveBeenCalledTimes(1))
      const qr = await screen.findByTestId('remote-key-qr')
      const value = qr.querySelector('[data-qr-value]')!.getAttribute('data-qr-value')!
      expect(value).toMatch(/^https:\/\/ea\.qdzwwqd\.top\/pair#/)
      expect(JSON.parse(Buffer.from(new URL(value).hash.slice(1), 'base64url').toString())).toEqual(
        keyPayload,
      )
      expect(screen.queryByTestId('remote-pairing-countdown')).toBeNull()
      expect(await screen.findByTestId('remote-key-usage')).toBeTruthy()
    })

    it('已生成:显示使用情况;「显示二维码」按需出示,「收起二维码」藏起来', async () => {
      api.status.mockResolvedValue(withKey({ state: 'online', pairing: null, pairingExpiresAt: null, controllerEpoch: null }))
      api.keyShow.mockResolvedValue(keyPayload)
      render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
      await screen.findByRole('button', { name: '显示二维码' })
      expect((await screen.findByTestId('remote-key-usage')).textContent).toContain('还没用过')
      expect(api.keyShow).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '显示二维码' }))
      await screen.findByTestId('remote-key-qr')
      fireEvent.click(await screen.findByRole('button', { name: '收起二维码' }))
      await waitFor(() => expect(screen.queryByTestId('remote-key-qr')).toBeNull())
    })

    it('用过之后显示最近使用时间', async () => {
      api.status.mockResolvedValue(
        withKey({
          state: 'online',
          pairing: null,
          pairingExpiresAt: null,
          controllerEpoch: null,
          accessKey: { present: true, relaySupported: true, createdAt: Date.now() - 86_400_000, lastUsedAt: new Date(2026, 11, 6, 21, 30).getTime() },
        }),
      )
      render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
      expect((await screen.findByTestId('remote-key-usage')).textContent).toContain('2026-12-06 21:30')
    })

    it('作废要点两下:第一下不调用 API,第二下才作废', async () => {
      let current = withKey({ state: 'online', pairing: null, pairingExpiresAt: null, controllerEpoch: null })
      api.status.mockImplementation(async () => current)
      api.keyShow.mockResolvedValue(keyPayload)
      api.keyRevoke.mockImplementation(async () => {
        current = { ...status, state: 'online', pairing: null, pairingExpiresAt: null, controllerEpoch: null }
        return current
      })
      render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
      fireEvent.click(await screen.findByRole('button', { name: '显示二维码' }))
      await screen.findByTestId('remote-key-qr')
      fireEvent.click(screen.getByRole('button', { name: '作废访问钥匙' }))
      expect(await screen.findByRole('button', { name: '再点一次确认作废' })).toBeTruthy()
      expect(api.keyRevoke).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '再点一次确认作废' }))
      await waitFor(() => expect(api.keyRevoke).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.queryByTestId('remote-key-qr')).toBeNull())
      expect(await screen.findByRole('button', { name: '生成访问钥匙' })).toBeTruthy()
      expect(toast.success).toHaveBeenCalledWith('访问钥匙已作废，凭它连接的手机已断开。')
    })

    it('中继版本过旧:说明原因,不给生成按钮', async () => {
      api.status.mockResolvedValue({ ...status, accessKey: { ...NO_KEY, relaySupported: false } })
      render(<RemoteAccessSection enabled selfHosted relayUrl="" allowRelay onSave={() => {}} />)
      await screen.findByTestId('remote-key')
      await waitFor(() =>
        expect(screen.getByTestId('remote-access-section').textContent).toContain('中继版本过旧'),
      )
      expect(screen.queryByRole('button', { name: '生成访问钥匙' })).toBeNull()
    })
  })
})

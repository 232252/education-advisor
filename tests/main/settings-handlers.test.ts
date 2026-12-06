// =============================================================
// batch 265 — 设置的三条 IPC(settings:get / set / reset)的行为测试
//
// 此前这个处理器只有一条源码级的接线用例(batch247),读 / 写 / 恢复默认全靠渲染层测试间接盖到:
// 写的那一条 300 多行,枚举校验、WebUI 字段校验、渠道密钥进 keystore、十来种「改了就要联动」的副作用,
// 哪一条都没被直接断言过。这里把处理器当真处理器跑:真实的 settingsService、真实的 handleIpc 包装
// (失败信封与日志标签都是它的),其余服务 mock。
//
// 顺带照出的缺陷:「恢复默认设置」清 keystore 里的渠道凭据时只清了飞书 / 钉钉 / 企微 ——
// 微信(weixin-bot-token)与 QQ(qq-client-secret)的凭据从来没人删过:恢复默认之后
// channels.weixin.enabled 回到默认的 true,旧凭据还在,下次一碰微信的配置就拿旧凭据重连;
// settings:get 也照样回「已加密保存」的占位符。
// =============================================================

import * as IPC from '@shared/ipc-channels'
import { app } from 'electron'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type SecretStore = Map<string, string>

const mocks = vi.hoisted(() => {
  const secrets: SecretStore = new Map()
  return {
    secrets,
    ipcHandle: vi.fn(),
    setLoginItemSettings: vi.fn(),
    getSecret: vi.fn((key: string) => secrets.get(key) ?? ''),
    setSecret: vi.fn((key: string, value: string) => {
      secrets.set(key, value)
    }),
    deleteSecret: vi.fn((key: string) => {
      secrets.delete(key)
    }),
    channelStart: vi.fn(async () => {}),
    channelStop: vi.fn(async () => {}),
    channelList: vi.fn((): unknown[] => []),
    getAdapter: vi.fn(() => undefined),
    isEnabled: vi.fn(() => false),
    feishuStop: vi.fn(async () => {}),
    registerBitableSync: vi.fn(),
    registerAutoBackup: vi.fn(),
    syncNativeTheme: vi.fn(),
    updateTray: vi.fn(),
    webUiSync: vi.fn(async () => {}),
    forgetAccessToken: vi.fn(),
    remoteSync: vi.fn(async () => {}),
    remoteReset: vi.fn(async () => {}),
    log: vi.fn(),
    setLogLevel: vi.fn(),
  }
})

vi.mock('electron', async () => {
  const { electronMock } = await import('./helpers/electron-mock')
  const mock = electronMock() as { app: Record<string, unknown> }
  return {
    ...mock,
    app: { ...mock.app, setLoginItemSettings: mocks.setLoginItemSettings },
    ipcMain: { handle: mocks.ipcHandle },
  }
})

vi.mock('../../src/main/services/channels/adapters/feishu/connection', () => ({
  feishuBotService: { stop: mocks.feishuStop },
}))
vi.mock('../../src/main/services/channels/manager', () => ({
  channelKeystoreKey: (id: string, field: string) =>
    `${id}-${field.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`,
  channelManager: {
    start: mocks.channelStart,
    stop: mocks.channelStop,
    list: mocks.channelList,
    getAdapter: mocks.getAdapter,
    isEnabled: mocks.isEnabled,
  },
}))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: { registerBitableSync: mocks.registerBitableSync, registerAutoBackup: mocks.registerAutoBackup },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: {
    getSecret: mocks.getSecret,
    setSecret: mocks.setSecret,
    deleteSecret: mocks.deleteSecret,
  },
}))
vi.mock('../../src/main/services/theme-service', () => ({ syncNativeTheme: mocks.syncNativeTheme }))
vi.mock('../../src/main/services/tray-service', () => ({ updateTray: mocks.updateTray }))
vi.mock('../../src/main/services/webui-service', () => ({
  webUiService: { syncFromSettings: mocks.webUiSync, forgetAccessToken: mocks.forgetAccessToken },
}))
vi.mock('../../src/main/services/remote-access', () => ({
  allowsInsecureRemoteRelay: () => false,
  normalizeRemoteRelayUrl: (value: string) => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' ? { url: url.toString().replace(/\/+$/, ''), origin: url.origin } : null
    } catch {
      return null
    }
  },
  validateRemoteRelayUrl: (value: unknown) =>
    typeof value === 'string' && value.startsWith('https://')
      ? null
      : 'remoteRelayUrl must be an absolute HTTPS URL without credentials, query or fragment',
  remoteAccessService: { syncFromSettings: mocks.remoteSync, reset: mocks.remoteReset },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: mocks.log, setLogLevel: mocks.setLogLevel }))

import enJson from '../../src/renderer/i18n/en.json'
import zhJson from '../../src/renderer/i18n/zh.json'
import {
  invalidateSettingsGetCache,
  registerSettingsHandlers,
  writeAgentSetting,
} from '../../src/main/ipc/settings-handlers'
import {
  MANAGED_CHANNELS,
  TRIMMED_SETTING_PATHS,
  reconnectFor,
  secretFieldFor,
} from '../../src/main/ipc/settings-channels'
import { DEFAULT_SETTINGS } from '../../src/main/services/settings/defaults'
import { settingsService } from '../../src/main/services/settings-service'

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
const event = {} as unknown

function handlerFor(channel: string): Handler {
  const call = mocks.ipcHandle.mock.calls.find(([ch]) => ch === channel)
  if (!call) throw new Error(`handler not registered: ${channel}`)
  return call[1] as Handler
}

// 注册只在 beforeAll 做一次;beforeEach 里的 vi.clearAllMocks() 会清掉 ipcHandle 的调用记录,所以先把手柄存下来
let getHandler: Handler
let setHandler: Handler
let resetHandler: Handler

async function get(): Promise<Record<string, any>> {
  return (await getHandler(event)) as Record<string, any>
}
async function set(path: string, value: unknown): Promise<{ success: boolean; error?: string }> {
  return (await setHandler(event, path, value)) as {
    success: boolean
    error?: string
  }
}
async function reset(): Promise<{ success: boolean }> {
  return (await resetHandler(event)) as { success: boolean }
}

const PLACEHOLDER = '__keystore__'

beforeAll(() => {
  registerSettingsHandlers({} as never)
  getHandler = handlerFor(IPC.IPC_SETTINGS_GET)
  setHandler = handlerFor(IPC.IPC_SETTINGS_SET)
  resetHandler = handlerFor(IPC.IPC_SETTINGS_RESET)
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.secrets.clear()
  mocks.channelList.mockReturnValue([])
  mocks.getAdapter.mockReturnValue(undefined)
  mocks.isEnabled.mockReturnValue(false)
  settingsService.reset()
  // settings:get 有一份 2 秒的响应缓存:服务自己的 reset() 不清它(清它的是 IPC 的 reset 处理器与 set),用例之间手动清
  invalidateSettingsGetCache()
})

/** 一个本进程自己接管的渠道(非 dsh-im),带一个 secret 字段 */
function localChannel(id: string, secretField: string) {
  const manifest = {
    id,
    label: id,
    description: '',
    icon: id,
    capabilities: {} as Record<string, unknown>,
    configSchema: [{ name: 'enabled', type: 'boolean' }, { name: secretField, type: 'secret' }],
  }
  mocks.getAdapter.mockImplementation((cid: string) => (cid === id ? { manifest } : undefined))
  mocks.channelList.mockReturnValue([{ manifest, configured: true, enabled: false, status: {} }])
}

describe('settings:get', () => {
  it('keystore 里有凭据的密文字段只回占位符,真实值不出主进程', async () => {
    mocks.secrets.set('feishu-app-secret', 'fs-real')
    mocks.secrets.set('dingtalk-client-secret', 'dt-real')
    mocks.secrets.set('wecom-secret', 'wm-real')
    mocks.secrets.set('weixin-bot-token', 'wx-real')
    mocks.secrets.set('qq-client-secret', 'qq-real')
    const got = await get()
    expect(got.feishu.appSecret).toBe(PLACEHOLDER)
    expect(got.channels.feishu.appSecret).toBe(PLACEHOLDER)
    expect(got.channels.dingtalk.clientSecret).toBe(PLACEHOLDER)
    expect(got.channels.wecom.secret).toBe(PLACEHOLDER)
    expect(got.channels.weixin.botToken).toBe(PLACEHOLDER)
    expect(got.channels.qq.clientSecret).toBe(PLACEHOLDER)
    expect(JSON.stringify(got)).not.toMatch(/fs-real|dt-real|wm-real|wx-real|qq-real/)
  })

  it('keystore 里没有凭据:字段保持设置里的值(空串)', async () => {
    const got = await get()
    expect(got.channels.feishu.appSecret).toBe('')
    expect(got.channels.weixin.botToken).toBe('')
  })

  it('本进程自己接管的渠道:secret 字段同样只回占位符', async () => {
    localChannel('yuanbao', 'appSecret')
    mocks.secrets.set('yuanbao-app-secret', 'yb-secret')
    const got = await get()
    expect(got.channels.yuanbao.appSecret).toBe(PLACEHOLDER)
  })

  it('2 秒内第二次读走缓存;set 之后缓存作废', async () => {
    mocks.getSecret.mockClear()
    await get()
    const readsAfterFirst = mocks.getSecret.mock.calls.length
    expect(readsAfterFirst).toBeGreaterThan(0)
    await get()
    expect(mocks.getSecret.mock.calls.length).toBe(readsAfterFirst)

    expect(await set('general.theme', 'dark')).toEqual({ success: true })
    await get()
    expect(mocks.getSecret.mock.calls.length).toBeGreaterThan(readsAfterFirst)
  })

  it('返回的是副本:改它不污染服务内存', async () => {
    const got = await get()
    got.general.theme = 'mutated'
    expect(settingsService.getSettings().general.theme).not.toBe('mutated')
  })

  it('WebUI 可读业务设置，但拿不到主机数据目录与 TLS 路径', async () => {
    await set('general.dataDir', 'C:\\private\\teacher-data')
    await set('general.webUiTlsCertPath', 'C:\\private\\cert.pem')
    await set('general.webUiTlsKeyPath', 'C:\\private\\key.pem')
    const remote = (await getHandler({ webUi: true, principal: 'teacher' })) as Record<string, any>
    expect(remote.general.theme).toBe(settingsService.getSettings().general.theme)
    expect(remote.general.dataDir).toBe('')
    expect(remote.general.webUiTlsCertPath).toBe('')
    expect(remote.general.webUiTlsKeyPath).toBe('')
    const desktop = await get()
    expect(desktop.general.dataDir).toBe('C:\\private\\teacher-data')
    expect(desktop.general.webUiTlsKeyPath).toBe('C:\\private\\key.pem')
    const internalAdmin = (await getHandler({ webUi: true, principal: 'admin' })) as Record<string, any>
    expect(internalAdmin.general.dataDir).toBe('C:\\private\\teacher-data')
    expect(internalAdmin.general.webUiTlsKeyPath).toBe('C:\\private\\key.pem')
  })
})

describe('settings:set — 校验', () => {
  it('枚举字段的非法值被拒,设置不变', async () => {
    const res = await set('general.theme', 'neon')
    expect(res.success).toBe(false)
    expect(res.error).toContain('Invalid value "neon" for general.theme')
    expect(settingsService.getSettings().general.theme).toBe('light')
    expect(mocks.syncNativeTheme).not.toHaveBeenCalled()
  })

  it('合法枚举值通过', async () => {
    expect(await set('general.theme', 'dark')).toEqual({ success: true })
    expect(settingsService.getSettings().general.theme).toBe('dark')
  })

  it('webUiPort 必须是 1024–65535 的整数', async () => {
    for (const bad of [80, 70000, '8080', 1023.5, null]) {
      const res = await set('general.webUiPort', bad)
      expect(res.success, String(bad)).toBe(false)
      expect(res.error).toContain('webUiPort must be an integer between 1024 and 65535')
    }
    expect(await set('general.webUiPort', 8080)).toEqual({ success: true })
    expect(settingsService.getSettings().general.webUiPort).toBe(8080)
  })

  it('定时时段必须是 HH:mm;星期必须是 0–6 的整数数组;IPv6 必须是布尔', async () => {
    expect((await set('general.webUiScheduleStart', '25:00')).error).toContain('must be HH:mm')
    expect((await set('general.webUiScheduleEnd', '7pm')).success).toBe(false)
    expect(await set('general.webUiScheduleStart', '07:30')).toEqual({ success: true })

    expect((await set('general.webUiScheduleDays', [7])).error).toContain('must be integers 0-6')
    expect((await set('general.webUiScheduleDays', [1, 'x'])).success).toBe(false)
    expect((await set('general.webUiScheduleDays', 'mon')).success).toBe(false)
    expect(await set('general.webUiScheduleDays', [0, 6])).toEqual({ success: true })

    expect((await set('general.webUiIpv6', 'yes')).error).toContain('webUiIpv6 must be boolean')
    expect(await set('general.webUiIpv6', false)).toEqual({ success: true })
  })

  it('远程访问布尔字段与 HTTPS relay 校验', async () => {
    expect((await set('general.remoteAccessEnabled', 'yes')).success).toBe(false)
    expect((await set('general.remoteAccessAllowRelay', 1)).success).toBe(false)
    // 「自部署中继」开关同样是布尔
    expect((await set('general.remoteRelaySelfHosted', 'yes')).success).toBe(false)
    expect(await set('general.remoteRelaySelfHosted', true)).toEqual({ success: true })
    expect(settingsService.getSettings().general.remoteRelaySelfHosted).toBe(true)
    expect((await set('general.remoteRelayUrl', 'http://relay.example')).success).toBe(false)
    expect(await set('general.remoteRelayUrl', ' https://relay.example/ ')).toEqual({ success: true })
    expect(settingsService.getSettings().general.remoteRelayUrl).toBe('https://relay.example')
  })

  it('不存在的路径:失败信封带原因,日志标签带上路径', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await set('general.nope', 1)
      expect(res.success).toBe(false)
      expect(res.error).toMatch(/not found/)
      expect(errorSpy).toHaveBeenCalledWith(
        `[IPC] settings:set failed for "general.nope":`,
        expect.stringContaining('not found'),
      )
    } finally {
      errorSpy.mockRestore()
    }
    expect(settingsService.getSettings().general.autoStart).toBe(false)
  })
})

describe('settings:set — 改了就要联动的字段', () => {
  it('开机启动 / 托盘 / 日志级别 / 主题', async () => {
    await set('general.autoStart', true)
    expect(mocks.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })

    await set('general.minimizeToTray', false)
    expect(mocks.updateTray).toHaveBeenLastCalledWith(false)

    await set('general.logLevel', 'warn')
    expect(mocks.setLogLevel).toHaveBeenLastCalledWith('warn')

    mocks.syncNativeTheme.mockClear()
    await set('general.theme', 'dark')
    expect(mocks.syncNativeTheme).toHaveBeenCalledTimes(1)
  })

  it('远程访问四个设置字段(含自部署中继开关)保存后立即同步', async () => {
    await set('general.remoteAccessEnabled', true)
    await set('general.remoteRelaySelfHosted', true)
    await set('general.remoteRelayUrl', 'https://relay.example')
    await set('general.remoteAccessAllowRelay', false)
    expect(mocks.remoteSync).toHaveBeenCalledTimes(4)
  })

  it('实验室管理总开关只收布尔值,默认开启', async () => {
    expect(settingsService.getSettings().general.labEnabled).toBe(true)
    expect((await set('general.labEnabled', 'off')).success).toBe(false)
    expect(await set('general.labEnabled', false)).toEqual({ success: true })
    expect(settingsService.getSettings().general.labEnabled).toBe(false)
    await set('general.labEnabled', true)
    expect(settingsService.getSettings().general.labEnabled).toBe(true)
  })

  it('飞书多维表格同步 / 自动备份 / WebUI:保存即生效', async () => {
    await set('feishu.bitableSync.enabled', true)
    await set('feishu.bitableSync.syncInterval', '0 * * * *')
    expect(mocks.registerBitableSync).toHaveBeenCalledTimes(2)

    await set('backup.autoBackupEnabled', true)
    await set('backup.autoBackupCron', '0 4 * * *')
    expect(mocks.registerAutoBackup).toHaveBeenCalledTimes(2)

    mocks.webUiSync.mockClear()
    await set('general.webUiPort', 9000)
    await set('general.timezone', 'UTC')
    await set('general.webUiTlsCertPath', 'C:/certs/a.pem')
    expect(mocks.webUiSync).toHaveBeenCalledTimes(3)

    mocks.registerBitableSync.mockClear()
    mocks.registerAutoBackup.mockClear()
    mocks.webUiSync.mockClear()
    await set('general.closeBehavior', 'tray')
    expect(mocks.registerBitableSync).not.toHaveBeenCalled()
    expect(mocks.registerAutoBackup).not.toHaveBeenCalled()
    expect(mocks.webUiSync).not.toHaveBeenCalled()
  })
})

describe('settings:set — 渠道密钥进 keystore,不写 settings.json', () => {
  const cases: Array<[string, string, string, string]> = [
    // [设置路径, keystore 键, 渠道 id, 设置里对应的字段名]
    ['channels.wecom.secret', 'wecom-secret', 'wecom', 'secret'],
    ['channels.dingtalk.clientSecret', 'dingtalk-client-secret', 'dingtalk', 'clientSecret'],
    ['channels.feishu.appSecret', 'feishu-app-secret', 'feishu', 'appSecret'],
  ]
  it.each(cases)('%s:新值去空白后进 keystore,设置文件里留空', async (path, key, id, field) => {
    expect(await set(path, '  s3cr3t  ')).toEqual({ success: true })
    expect(mocks.setSecret).toHaveBeenCalledWith(key, 's3cr3t')
    expect(mocks.secrets.get(key)).toBe('s3cr3t')
    const block = (settingsService.getSettings().channels as unknown as Record<string, Record<string, string>>)[id]
    expect(block[field]).toBe('')
    expect(JSON.stringify(settingsService.getSettings())).not.toContain('s3cr3t')
  })

  it.each(cases)('%s:清空 = 删除 keystore 里的那一把,并停掉渠道', async (path, key, id) => {
    mocks.secrets.set(key, 'old')
    expect(await set(path, '')).toEqual({ success: true })
    expect(mocks.deleteSecret).toHaveBeenCalledWith(key)
    expect(mocks.secrets.has(key)).toBe(false)
    expect(mocks.channelStop).toHaveBeenCalledWith(id)
  })

  it.each(cases)('%s:原样回传占位符 = 用户没改,不动 keystore', async (path, key) => {
    mocks.secrets.set(key, 'old')
    expect(await set(path, PLACEHOLDER)).toEqual({ success: true })
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(mocks.deleteSecret).not.toHaveBeenCalled()
    expect(mocks.secrets.get(key)).toBe('old')
  })

  it('旧路径 feishu.appSecret 与新路径同一把钥匙', async () => {
    expect(await set('feishu.appSecret', 'legacy')).toEqual({ success: true })
    expect(mocks.secrets.get('feishu-app-secret')).toBe('legacy')
    mocks.secrets.set('feishu-app-secret', 'old')
    await set('feishu.appSecret', '')
    expect(mocks.secrets.has('feishu-app-secret')).toBe(false)
    expect(settingsService.getSettings().feishu.appSecret).toBe('')
  })

  it('凭据齐全且启用时重连,否则停', async () => {
    mocks.secrets.set('wecom-secret', 's')
    settingsService.update('channels.wecom.botId', 'bot-1')
    await set('channels.wecom.agentId', 'main')
    expect(mocks.channelStart).toHaveBeenLastCalledWith('wecom')

    settingsService.update('channels.wecom.enabled', false)
    await set('channels.wecom.agentId', 'main')
    expect(mocks.channelStop).toHaveBeenLastCalledWith('wecom')
  })

  it('keystore 里没有凭据时,开关与身份字段齐全也不连,反而停', async () => {
    settingsService.update('channels.wecom.botId', 'bot-1') // enabled 默认就是 true
    await set('channels.wecom.agentId', 'main')
    expect(mocks.channelStart).not.toHaveBeenCalled()
    expect(mocks.channelStop).toHaveBeenLastCalledWith('wecom')
  })

  it('本进程自己接管的渠道:secret 进 keystore,设置文件留空,并按开关连接', async () => {
    localChannel('yuanbao', 'appSecret')
    mocks.isEnabled.mockReturnValue(true)

    expect(await set('channels.yuanbao.appSecret', 'k1')).toEqual({ success: true })
    expect(mocks.secrets.get('yuanbao-app-secret')).toBe('k1')
    expect(settingsService.getSettings().channels.yuanbao.appSecret).toBe('')
    expect(mocks.channelStart).toHaveBeenLastCalledWith('yuanbao')

    await set('channels.yuanbao.appSecret', PLACEHOLDER)
    expect(mocks.secrets.get('yuanbao-app-secret')).toBe('k1')

    mocks.isEnabled.mockReturnValue(false)
    await set('channels.yuanbao.appSecret', '')
    expect(mocks.secrets.has('yuanbao-app-secret')).toBe(false)
    expect(mocks.channelStop).toHaveBeenLastCalledWith('yuanbao', { userInitiated: true })
  })

  it('渠道 id / 地址这类凭据去首尾空白后保存', async () => {
    expect(await set('channels.dingtalk.clientId', '  cid  ')).toEqual({ success: true })
    expect(settingsService.getSettings().channels.dingtalk.clientId).toBe('cid')
    expect(await set('channels.weixin.baseUrl', ' https://ilinkai.weixin.qq.com \n')).toEqual({
      success: true,
    })
    expect(settingsService.getSettings().channels.weixin.baseUrl).toBe('https://ilinkai.weixin.qq.com')
  })
})

describe('settings:reset', () => {
  it('设置回到默认;keystore 里的渠道凭据与 WebUI 令牌清掉', async () => {
    for (const key of [
      'feishu-app-secret',
      'dingtalk-client-secret',
      'wecom-secret',
      'webui-access-token',
      'webui-cf-tunnel-token',
    ]) {
      mocks.secrets.set(key, 'x')
    }
    await set('general.theme', 'dark')
    await set('general.autoStart', true)

    expect(await reset()).toEqual({ success: true })
    const s = settingsService.getSettings()
    expect(s.general.theme).toBe('light')
    expect(s.general.autoStart).toBe(false)
    for (const key of [
      'feishu-app-secret',
      'dingtalk-client-secret',
      'wecom-secret',
      'webui-access-token',
      'webui-cf-tunnel-token',
    ]) {
      expect(mocks.secrets.has(key), key).toBe(false)
    }
  })

  it('微信、QQ 的凭据同样清掉、渠道停掉(此前没人删:默认 enabled=true,旧凭据会被拿去重连)', async () => {
    mocks.secrets.set('weixin-bot-token', 'tok')
    mocks.secrets.set('qq-client-secret', 'sec')
    await reset()
    expect(mocks.secrets.has('weixin-bot-token')).toBe(false)
    expect(mocks.secrets.has('qq-client-secret')).toBe(false)
    expect(mocks.channelStop).toHaveBeenCalledWith('weixin')
    expect(mocks.channelStop).toHaveBeenCalledWith('qq')
    // 读回来的也不再是「已加密保存」
    const got = await get()
    expect(got.channels.weixin.botToken).toBe('')
    expect(got.channels.qq.clientSecret).toBe('')
  })

  it('本进程自己接管的渠道:secret 清掉、渠道停掉;dsh-im 的与「即将支持」的不经这条路动', async () => {
    const manifestOf = (id: string, secretField: string, extra: Record<string, unknown> = {}) => ({
      id,
      label: id,
      description: '',
      icon: id,
      capabilities: {},
      configSchema: [
        { name: 'enabled', type: 'boolean' },
        { name: secretField, type: 'secret' },
      ],
      ...extra,
    })
    mocks.secrets.set('yuanbao-app-secret', 'yb')
    mocks.secrets.set('slack-bot-token', 'slack') // dsh-im 接管的频道
    mocks.secrets.set('herew-bot-token', 'soon') // 即将支持:只有占位卡
    mocks.channelList.mockReturnValue([
      { manifest: manifestOf('yuanbao', 'appSecret'), configured: true, enabled: true, status: {} },
      { manifest: manifestOf('slack', 'botToken'), configured: true, enabled: true, status: {} },
      {
        manifest: manifestOf('herew', 'botToken', { comingSoon: true }),
        configured: false,
        enabled: false,
        status: {},
      },
    ])

    await reset()

    expect(mocks.secrets.has('yuanbao-app-secret')).toBe(false)
    expect(mocks.channelStop).toHaveBeenCalledWith('yuanbao', { userInitiated: true })
    expect(mocks.secrets.get('slack-bot-token')).toBe('slack')
    expect(mocks.secrets.get('herew-bot-token')).toBe('soon')
    expect(mocks.channelStop).not.toHaveBeenCalledWith('slack', expect.anything())
    expect(mocks.channelStop).not.toHaveBeenCalledWith('herew', expect.anything())
  })

  it('恢复默认后把登录项 / 托盘 / 日志级别 / 主题 / 定时任务 / WebUI 一并同步', async () => {
    await set('general.autoStart', true)
    await set('general.minimizeToTray', false)
    await set('general.logLevel', 'debug')
    await set('general.theme', 'dark')
    mocks.setLoginItemSettings.mockClear()
    mocks.updateTray.mockClear()
    mocks.setLogLevel.mockClear()
    mocks.syncNativeTheme.mockClear()
    mocks.registerBitableSync.mockClear()
    mocks.registerAutoBackup.mockClear()
    mocks.webUiSync.mockClear()
    mocks.forgetAccessToken.mockClear()
    mocks.remoteReset.mockClear()

    await reset()

    expect(mocks.setLoginItemSettings).toHaveBeenLastCalledWith({ openAtLogin: false })
    expect(mocks.updateTray).toHaveBeenLastCalledWith(true)
    expect(mocks.setLogLevel).toHaveBeenLastCalledWith('info')
    expect(mocks.syncNativeTheme).toHaveBeenCalledTimes(1)
    expect(mocks.registerBitableSync).toHaveBeenCalledTimes(1)
    expect(mocks.registerAutoBackup).toHaveBeenCalledTimes(1)
    expect(mocks.webUiSync).toHaveBeenCalledTimes(1)
    expect(mocks.forgetAccessToken).toHaveBeenCalledTimes(1)
    expect(mocks.remoteReset).toHaveBeenCalledTimes(1)
    expect(mocks.feishuStop).toHaveBeenCalledTimes(1)
  })
})

describe('settings-channels 的表(batch266:新增渠道只改这一处,这里防表写错)', () => {
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>(
      (node, key) => (node as Record<string, unknown> | undefined)?.[key],
      DEFAULT_SETTINGS,
    )

  it('五个受管渠道都在表里;凭据键、密文字段互不重复', () => {
    const ids = MANAGED_CHANNELS.map((channel) => channel.id)
    expect(ids).toEqual(expect.arrayContaining(['feishu', 'dingtalk', 'wecom', 'weixin', 'qq']))
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(MANAGED_CHANNELS.map((channel) => channel.secretKey)).size).toBe(ids.length)
    expect(new Set(MANAGED_CHANNELS.map((channel) => channel.secretPath)).size).toBe(ids.length)
  })

  it('表里的每个路径都真实存在于默认设置', () => {
    for (const channel of MANAGED_CHANNELS) {
      expect(typeof resolve(channel.secretPath), channel.secretPath).toBe('string')
      for (const path of channel.identityPaths) expect(resolve(path), path).toBeDefined()
      for (const path of channel.reconnectPaths) expect(resolve(path), path).toBeDefined()
    }
  })

  it('旧路径 feishu.appSecret 与新路径指向同一把钥匙;凭据与身份字段都会被去空白', () => {
    expect(secretFieldFor('feishu.appSecret')?.channel).toBe(
      secretFieldFor('channels.feishu.appSecret')?.channel,
    )
    expect(secretFieldFor('feishu.appSecret')?.settingsPath).toBe('feishu.appSecret')
    expect(secretFieldFor('general.theme')).toBeNull()
    expect(TRIMMED_SETTING_PATHS.has('feishu.appSecret')).toBe(true)
    for (const channel of MANAGED_CHANNELS) {
      expect(TRIMMED_SETTING_PATHS.has(channel.secretPath), channel.secretPath).toBe(true)
      for (const path of channel.identityPaths) {
        expect(TRIMMED_SETTING_PATHS.has(path), path).toBe(true)
      }
    }
  })

  it('重连表:飞书 appId 的两条路径不在这里(由镜像逻辑那一处重连,免得连两次)', () => {
    expect(reconnectFor('feishu.appId')).toBeNull()
    expect(reconnectFor('channels.feishu.appId')).toBeNull()
    expect(reconnectFor('general.theme')).toBeNull()
    expect(reconnectFor('channels.feishu.enabled')).toBeInstanceOf(Promise)
  })

  it('恢复默认清的是整张表:每个渠道的凭据键都删、都停', async () => {
    for (const channel of MANAGED_CHANNELS) mocks.secrets.set(channel.secretKey, 'x')
    await reset()
    for (const channel of MANAGED_CHANNELS) {
      expect(mocks.secrets.has(channel.secretKey), channel.secretKey).toBe(false)
      // 飞书那条长连接由 feishuBotService 停
      if (channel.id !== 'feishu') {
        expect(mocks.channelStop).toHaveBeenCalledWith(channel.id)
      }
    }
    expect(mocks.feishuStop).toHaveBeenCalledTimes(1)
  })
})

describe('恢复默认设置的确认文案与处理器的行为一致', () => {
  it('不再说「不会清除飞书凭证」(处理器会清),并点明渠道凭据与数据目录', async () => {
    const zh = (zhJson as Record<string, string>)['settings.reset.confirm']
    const en = (enJson as Record<string, string>)['settings.reset.confirm']
    // 开源第一版起处理器就清 feishu-app-secret,文案却一直承诺不清(batch265 才对上)
    expect(zh).not.toMatch(/不会清除飞书凭证/)
    expect(en).not.toMatch(/Feishu credentials will be preserved/i)
    expect(zh).toMatch(/渠道登录凭据.*清除/)
    expect(en).toMatch(/credentials.*cleared/i)
    expect(zh).toMatch(/数据目录/)
    expect(en).toMatch(/data directory/i)

    // 行为侧:处理器确实清、确实把数据目录回到默认
    mocks.secrets.set('feishu-app-secret', 'x')
    await set('general.dataDir', 'D:/ea-data')
    await reset()
    expect(mocks.secrets.has('feishu-app-secret')).toBe(false)
    expect(settingsService.getSettings().general.dataDir).toBe('')
  })
})

describe('writeAgentSetting — 对话工具改设置只认白名单 (ADR 0016)', () => {
  it('白名单里的五个键走与设置界面同一条路径:落盘、清缓存、该联动的联动', async () => {
    expect(await writeAgentSetting('general.remoteAccessEnabled', true)).toBeNull()
    expect(settingsService.getSettings().general.remoteAccessEnabled).toBe(true)
    expect(mocks.remoteSync).toHaveBeenCalledTimes(1)

    expect(await writeAgentSetting('general.labEnabled', false)).toBeNull()
    expect(settingsService.getSettings().general.labEnabled).toBe(false)
    // 实验室开关没有需要联动的服务
    expect(mocks.remoteSync).toHaveBeenCalledTimes(1)

    expect(await writeAgentSetting('general.remoteRelayUrl', 'https://relay.example/')).toBeNull()
    expect(settingsService.getSettings().general.remoteRelayUrl).toBe('https://relay.example') // 与界面同一条归一化: 去掉末尾的 /
    expect(mocks.remoteSync).toHaveBeenCalledTimes(2)
  })

  it('值不合法时拒绝,设置不变', async () => {
    const rejected = await writeAgentSetting('general.remoteAccessEnabled', 'on')
    expect(rejected?.success).toBe(false)
    expect(settingsService.getSettings().general.remoteAccessEnabled).toBe(false)
    expect(mocks.remoteSync).not.toHaveBeenCalled()
  })

  it('白名单之外的键一律拒绝,连校验和落盘都不发生', async () => {
    for (const path of [
      'general.theme',
      'general.language',
      'general.webUiPort',
      'general.webUiBind',
      'general.autoStart',
      'general.dataDir',
      'chat.thinkingLevel',
      'channels.feishu.appId',
      'ai.apiKey',
    ]) {
      const rejected = await writeAgentSetting(path, 'x')
      expect(rejected?.success).toBe(false)
      expect(rejected?.error).toContain(path)
    }
    expect(settingsService.getSettings().general.theme).toBe(DEFAULT_SETTINGS.general.theme)
    expect(mocks.remoteSync).not.toHaveBeenCalled()
    expect(mocks.webUiSync).not.toHaveBeenCalled()
    expect(mocks.setLoginItemSettings).not.toHaveBeenCalled()
    expect(mocks.secrets.size).toBe(0)
  })

  it('对话工具写入之后,设置界面立刻读到新值(不走旧缓存)', async () => {
    expect((await get()).general.remoteAccessEnabled).toBe(false)
    await writeAgentSetting('general.remoteAccessEnabled', true)
    expect((await get()).general.remoteAccessEnabled).toBe(true)
  })
})

afterAll(async () => {
  await settingsService.flush()
})

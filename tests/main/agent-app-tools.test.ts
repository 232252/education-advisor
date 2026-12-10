// =============================================================
// 应用管理工具(app_status / app_set_setting / remote_*)— ADR 0016
// 覆盖: 返回值里没有配对码、钥匙、密码、设备 ID、中继账号;
//       每个写操作先教师确认再动手, 取消时什么都不发生;
//       app_set_setting 先校验再确认, 值不合法不让教师白点;
//       配对 / 生成钥匙只通知电脑端弹面板; 没有登录中继账号的工具
// =============================================================

import * as IPC from '@shared/ipc-channels'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  fanout: vi.fn(),
  validate: vi.fn(),
  writeAgentSetting: vi.fn(),
  status: {} as Record<string, unknown>,
  settings: { general: {} as Record<string, unknown> },
  labEnabled: true,
  start: vi.fn(),
  stop: vi.fn(),
  revoke: vi.fn(),
  pair: vi.fn(),
  keyCreate: vi.fn(),
  keyRevoke: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => path.join(fileTmpDir(), 'agent-app-tools-test'), isPackaged: false },
}))
vi.mock('../../src/main/services/remote-access', () => ({
  remoteAccessService: {
    getStatus: () => mocks.status,
    start: mocks.start,
    stop: mocks.stop,
    revoke: mocks.revoke,
    pair: mocks.pair,
    keyCreate: mocks.keyCreate,
    keyRevoke: mocks.keyRevoke,
  },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => mocks.settings },
}))
vi.mock('../../src/main/services/teacher-confirm', () => ({
  requireTeacherConfirm: mocks.confirm,
}))
vi.mock('../../src/main/ipc/broadcast', () => ({ fanoutWebUi: mocks.fanout }))
vi.mock('../../src/main/ipc/settings-handlers', () => ({
  validateSettingValue: mocks.validate,
  writeAgentSetting: mocks.writeAgentSetting,
}))
vi.mock('../../src/main/services/lab/lab-switch', () => ({
  isLabEnabled: () => mocks.labEnabled,
}))

import {
  appManageTools,
  appReadTools,
  appSetSettingTool,
  appStatusTool,
  remoteDisconnectTool,
  remoteKeyCreateTool,
  remoteKeyRevokeTool,
  remotePairTool,
  remoteStartTool,
  remoteStopTool,
  remoteAccessSummary,
} from '../../src/main/services/agent/app-tools'

/** 这些片段只许出现在主进程内存里:任何工具的返回值里出现一个就算泄漏 */
const SECRETS = [
  'PAIR-CODE-XYZ',
  'KEY-HOST-PRIVATE-KEY',
  'device-secret-id',
  'teacher-account',
  'RELAY-TOKEN',
  'bridge-token',
]

const FULL_STATUS = {
  enabled: true,
  state: 'pairing',
  relayUrl: 'https://relay.example',
  deviceId: 'device-secret-id',
  pairing: { code: 'PAIR-CODE-XYZ', url: 'https://relay.example/pair?code=PAIR-CODE-XYZ' },
  pairingExpiresAt: 1_700_000_000_000,
  controllerEpoch: 7,
  connectionMode: 'relay',
  error: null,
  relayAuth: { loggedIn: true, username: 'teacher-account', token: 'RELAY-TOKEN' },
  account: 'teacher-account',
  authIssue: null,
  accessKey: { present: true, relaySupported: true, createdAt: 1, lastUsedAt: 2 },
  controllerViaKey: false,
  // 多出来的字段也不该被原样带出去
  agentConfig: { bridgeToken: 'bridge-token', devicePrivateKey: 'KEY-HOST-PRIVATE-KEY' },
}

interface ToolResult {
  content: Array<{ text: string }>
  details: Record<string, unknown>
}

/** 工具的 execute 参数类型由 schema 推出来; 测试里统一按 (id, params) 调用 */
const exec = (tool: unknown, params: unknown = {}) =>
  (tool as { execute: (...args: unknown[]) => Promise<ToolResult> }).execute('call-1', params)
const text = (result: ToolResult): string => result.content[0]?.text ?? ''
// biome-ignore lint/suspicious/noExplicitAny: 测试里按鸭子类型读工具返回的 JSON
const data = (result: ToolResult): Record<string, any> => JSON.parse(text(result)) as Record<string, any>
const expectNoSecrets = (value: unknown) => {
  const json = JSON.stringify(value)
  for (const secret of SECRETS) expect(json).not.toContain(secret)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.labEnabled = true
  mocks.status = structuredClone(FULL_STATUS)
  mocks.settings = {
    general: {
      labEnabled: true,
      remoteAccessEnabled: true,
      remoteRelaySelfHosted: false,
      remoteRelayUrl: 'https://relay.example',
      remoteAccessAllowRelay: true,
    },
  }
  mocks.confirm.mockResolvedValue(undefined)
  mocks.validate.mockReturnValue(null)
  mocks.writeAgentSetting.mockResolvedValue(null)
})

describe('工具清单', () => {
  it('读只有一个 app_status;写是七个,没有登录中继账号、也没有读出钥匙的那一个', () => {
    expect(appReadTools.map((tool) => tool.name)).toEqual(['app_status'])
    expect(appManageTools.map((tool) => tool.name)).toEqual([
      'app_set_setting',
      'remote_start',
      'remote_stop',
      'remote_disconnect',
      'remote_pair',
      'remote_key_create',
      'remote_key_revoke',
    ])
  })

  it('源码里没有调用登录 / 登出 / 读出钥匙材料:密码不该进对话,钥匙材料不该进工具', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'src/main/services/agent/app-tools.ts'),
      'utf8',
    )
    expect(source).not.toMatch(/remoteAccessService\.(login|logout|keyShow)\(/)
  })
})

describe('app_status', () => {
  it('只读,不确认、不写、不弹面板', async () => {
    const result = await exec(appStatusTool)
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.writeAgentSetting).not.toHaveBeenCalled()
    expect(mocks.fanout).not.toHaveBeenCalled()
    expect(data(result)).toMatchObject({
      lab: { enabled: true },
      settings: {
        'general.labEnabled': true,
        'general.remoteAccessEnabled': true,
        'general.remoteRelaySelfHosted': false,
        'general.remoteRelayUrl': 'https://relay.example',
        'general.remoteAccessAllowRelay': true,
      },
    })
    // 设置那一段只有这五个键:别的设置(哪怕带凭据)不会被顺手带出去
    expect(Object.keys(data(result).settings).sort()).toEqual(
      [
        'general.labEnabled',
        'general.remoteAccessEnabled',
        'general.remoteRelaySelfHosted',
        'general.remoteRelayUrl',
        'general.remoteAccessAllowRelay',
      ].sort(),
    )
  })

  it('状态里有配对码、设备 ID、账号、钥匙材料时,返回值里一个都没有', async () => {
    const result = await exec(appStatusTool)
    const summary = data(result).remoteAccess
    expect(summary).toMatchObject({
      enabled: true,
      state: 'pairing',
      pairingActive: true,
      pairingExpiresAt: 1_700_000_000_000,
      accessKey: { present: true, relaySupported: true, createdAt: 1, lastUsedAt: 2 },
      controllerConnected: false,
      controllerViaKey: false,
      error: null,
      authIssue: null,
    })
    expect(Object.keys(summary).sort()).toEqual(
      [
        'accessKey',
        'authIssue',
        'connectionMode',
        'controllerConnected',
        'controllerViaKey',
        'enabled',
        'error',
        'pairingActive',
        'pairingExpiresAt',
        'relayUrl',
        'state',
      ].sort(),
    )
    expectNoSecrets(result)
  })

  it('直接拿摘要函数也带不出凭据', () => {
    expectNoSecrets(remoteAccessSummary(FULL_STATUS as never))
  })
})

describe('app_set_setting', () => {
  it('先教师确认(settings-write,写明设置与新值),确认之后才写', async () => {
    const result = await exec(appSetSettingTool, {
      path: 'general.remoteAccessEnabled',
      value: false,
    })
    expect(mocks.validate).toHaveBeenCalledWith('general.remoteAccessEnabled', false)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(mocks.confirm).toHaveBeenCalledWith(
      { kind: 'settings-write', detail: '远程访问 → 关' },
      undefined,
    )
    expect(mocks.writeAgentSetting).toHaveBeenCalledWith('general.remoteAccessEnabled', false)
    expect(mocks.confirm.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.writeAgentSetting.mock.invocationCallOrder[0] as number,
    )
    expect(result.details.summary).toBe('已保存设置:远程访问')
  })

  it('中继地址:确认框里写的是要保存的地址', async () => {
    await exec(appSetSettingTool, { path: 'general.remoteRelayUrl', value: 'https://r.example/' })
    expect(mocks.confirm).toHaveBeenCalledWith(
      { kind: 'settings-write', detail: '中继地址 → https://r.example/' },
      undefined,
    )
  })

  it('值不合法:直接报错,不让教师白点一次确认,也不写', async () => {
    mocks.validate.mockReturnValue({ success: false, error: 'remoteRelayUrl must use https' })
    await expect(
      exec(appSetSettingTool, { path: 'general.remoteRelayUrl', value: 'http://plain.example' }),
    ).rejects.toThrow('https')
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.writeAgentSetting).not.toHaveBeenCalled()
  })

  it('教师取消:设置不变', async () => {
    mocks.confirm.mockRejectedValue(new Error('教师取消了修改设置，设置未更改'))
    await expect(
      exec(appSetSettingTool, { path: 'general.labEnabled', value: false }),
    ).rejects.toThrow('教师取消了修改设置')
    expect(mocks.writeAgentSetting).not.toHaveBeenCalled()
  })

  it('写入被拒(白名单 / 校验在写入路径里再拦一次):如实报错', async () => {
    mocks.writeAgentSetting.mockResolvedValue({
      success: false,
      error: '对话工具不能修改设置项 general.remoteAccessEnabled',
    })
    await expect(
      exec(appSetSettingTool, { path: 'general.remoteAccessEnabled', value: false }),
    ).rejects.toThrow('对话工具不能修改设置项')
  })

  it('参数只认白名单里的五个键', () => {
    const param = appSetSettingTool.parameters as { properties: { path: { anyOf: Array<{ const: string }> } } }
    expect(param.properties.path.anyOf.map((option) => option.const)).toEqual([
      'general.labEnabled',
      'general.remoteAccessEnabled',
      'general.remoteRelaySelfHosted',
      'general.remoteRelayUrl',
      'general.remoteAccessAllowRelay',
    ])
  })
})

describe('远程访问的写操作:先确认再执行', () => {
  const cases = [
    { tool: remoteStartTool, method: 'start', input: { kind: 'remote-control', detail: '开启远程访问' } },
    { tool: remoteStopTool, method: 'stop', input: { kind: 'remote-control', detail: '关闭远程访问' } },
    {
      tool: remoteDisconnectTool,
      method: 'revoke',
      input: { kind: 'remote-control', detail: '断开当前控制者并作废配对' },
    },
    {
      tool: remotePairTool,
      method: 'pair',
      input: { kind: 'remote-control', detail: '生成配对二维码(在电脑端显示)' },
    },
    {
      tool: remoteKeyCreateTool,
      method: 'keyCreate',
      input: { kind: 'remote-control', detail: '生成访问钥匙(二维码在电脑端显示)' },
    },
    // 作废钥匙是删除类: 对话里委托了也每次问(ADR 0023)
    {
      tool: remoteKeyRevokeTool,
      method: 'keyRevoke',
      input: { kind: 'remote-control', detail: '作废访问钥匙', alwaysAsk: true },
    },
  ] as const

  for (const { tool, method, input } of cases) {
    it(`${tool.name}: 确认类型是 remote-control,确认之后才调用 ${method}()`, async () => {
      const result = await exec(tool)
      expect(mocks.confirm).toHaveBeenCalledWith(input, undefined)
      expect(mocks[method]).toHaveBeenCalledTimes(1)
      expect(mocks.confirm.mock.invocationCallOrder[0]).toBeLessThan(
        mocks[method].mock.invocationCallOrder[0] as number,
      )
      expectNoSecrets(result)
    })

    it(`${tool.name}: 教师取消时 ${method}() 不会被调用`, async () => {
      mocks.confirm.mockRejectedValue(new Error('教师取消了远程访问操作，没有做任何更改'))
      await expect(exec(tool)).rejects.toThrow('教师取消了远程访问操作')
      expect(mocks[method]).not.toHaveBeenCalled()
      expect(mocks.fanout).not.toHaveBeenCalled()
    })
  }

  it('六个写操作里只有作废访问钥匙标了「每次都问」(删除类不给委托)', async () => {
    for (const { tool } of cases) await exec(tool)
    const alwaysAsked = mocks.confirm.mock.calls.map(
      ([input]) => (input as { alwaysAsk?: boolean }).alwaysAsk === true,
    )
    expect(alwaysAsked).toEqual([false, false, false, false, false, true])
  })

  it('配对:只通知电脑端弹面板,返回值里没有配对码', async () => {
    mocks.pair.mockResolvedValue({ code: 'PAIR-CODE-XYZ' })
    const result = await exec(remotePairTool)
    expect(mocks.fanout).toHaveBeenCalledTimes(1)
    expect(mocks.fanout).toHaveBeenCalledWith(IPC.IPC_REMOTE_ACCESS_SHOW_PANEL, { reason: 'pair' })
    expect(data(result)).toEqual({ shownOn: 'desktop', pairingActive: true, pairingExpiresAt: 1_700_000_000_000 })
    expectNoSecrets(result)
  })

  it('生成访问钥匙:通知电脑端弹面板并出示钥匙二维码,返回值里没有钥匙材料', async () => {
    mocks.keyCreate.mockResolvedValue(structuredClone(FULL_STATUS))
    const result = await exec(remoteKeyCreateTool)
    expect(mocks.fanout).toHaveBeenCalledWith(IPC.IPC_REMOTE_ACCESS_SHOW_PANEL, { reason: 'key' })
    expect(data(result)).toEqual({ shownOn: 'desktop', accessKeyPresent: true })
    expectNoSecrets(result)
  })

  it('配对失败时不弹面板', async () => {
    mocks.pair.mockRejectedValue(new Error('relay unreachable'))
    await expect(exec(remotePairTool)).rejects.toThrow('relay unreachable')
    expect(mocks.fanout).not.toHaveBeenCalled()
  })
})

// =============================================================
// batch 165 — 出厂重置没有真正清掉定时任务(重启后复活)
//
// 缺陷:factoryResetAll 只删了磁盘上的 cron.user.json / cron-logs.jsonl:
//   1. 内存里的用户任务与 agent-schedule 覆盖原样保留 → 重置前刚点过的
//      toggle 的 500ms 节流写盘、或之后的任何 toggle / 退出 flush,都会把
//      旧任务重新写回 cron.user.json —— 教师看到"重置成功",重启后定时任务复活;
//   2. cron.schedule-overrides.json 完全没删 —— 自动任务的启用/删除状态
//      在重置后原样保留。
// 契约:重置时先清内存与挂起写盘,再删三个 cron 文件;overrides 一并删除。
// =============================================================

import fsp from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const root = `${tmpBase}${sep}cron-factory-reset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    root,
    userDataDir: `${root}${sep}userData`,
    appDataDir: `${root}${sep}appData`,
    eaaDataDir: `${root}${sep}eaa-data`,
    dbPath: `${root}${sep}workstation.db`,
    resetSpy: vi.fn(),
    registerBitableSync: vi.fn(),
    registerAutoBackup: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return mocks.userDataDir
      if (name === 'appData') return mocks.appDataDir
      throw new Error(`Unexpected path: ${name}`)
    },
    getVersion: () => '0.1.0-test',
    isPackaged: false,
    setLoginItemSettings: vi.fn(),
  },
}))

/** 真实 cron-service 需要的最小依赖桩 */
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  setLogLevel: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
  clearAllLogs: vi.fn(async () => 0),
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    getSettings: () => ({ general: { schedulerEnabled: true, minimizeToTray: false } }),
    update: vi.fn(),
    flush: vi.fn(async () => {}),
    reset: vi.fn(),
    reloadFromDisk: vi.fn(),
  },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn(() => ''), ready: vi.fn(async () => {}), clearAll: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: () => mocks.eaaDataDir, shutdown: vi.fn() },
}))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: { getDbPath: () => mocks.dbPath, close: vi.fn(async () => {}), checkpointWal: vi.fn(() => true) },
}))
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => ({
    dbPath: mocks.dbPath,
    eaaDataDir: mocks.eaaDataDir,
    academicsDir: `${mocks.root}\\academics`,
    profilesDir: `${mocks.root}\\profiles`,
    gradingDir: `${mocks.root}\\grading`,
    memoryDir: `${mocks.root}\\memory`,
    userSkillsDir: `${mocks.root}\\skills`,
  }),
  resolveAppDataDir: () => mocks.appDataDir,
}))
vi.mock('../../src/main/services/agent/class-context', () => ({
  invalidateClassContextCache: vi.fn(),
}))
vi.mock('../../src/main/services/theme-service', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../../src/main/services/tray-service', () => ({ updateTray: vi.fn() }))
vi.mock('../../src/main/services/channels/adapters/feishu/connection', () => ({
  feishuBotService: { stop: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/channels/adapters/dingtalk/connection', () => ({
  dingtalkBotService: { stop: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/channels/adapters/wecom/connection', () => ({
  wecomBotService: { stop: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    resetScheduleStateForFactoryReset: mocks.resetSpy,
    registerBitableSync: mocks.registerBitableSync,
    registerAutoBackup: mocks.registerAutoBackup,
  },
}))

import { factoryResetAll } from '../../src/main/services/factory-reset'

const cronUserFile = () => path.join(mocks.userDataDir, 'cron.user.json')
const overridesFile = () => path.join(mocks.userDataDir, 'cron.schedule-overrides.json')

beforeAll(async () => {
  await fsp.mkdir(mocks.userDataDir, { recursive: true })
})

afterAll(async () => {
  await fsp.rm(mocks.root, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('factoryResetAll — 定时任务状态', () => {
  it('先清内存(挂起写盘)再删文件:user.json / logs / overrides 全部删除', async () => {
    await fsp.writeFile(cronUserFile(), JSON.stringify({ tasks: [{ id: 'u1', name: '旧任务' }] }))
    await fsp.writeFile(overridesFile(), JSON.stringify({ enabled: {}, deleted: [] }))
    await fsp.writeFile(path.join(mocks.userDataDir, 'cron-logs.jsonl'), 'log\n')

    // 在 reset 被调用的瞬间检查文件状态:必须还没删(证明"先清内存后删文件"的顺序)
    let filesStillThereAtReset = false
    mocks.resetSpy.mockImplementation(() => {
      filesStillThereAtReset = existsSync(cronUserFile()) && existsSync(overridesFile())
      return 1
    })

    await factoryResetAll()

    expect(mocks.resetSpy).toHaveBeenCalledTimes(1)
    expect(filesStillThereAtReset).toBe(true)
    expect(existsSync(cronUserFile())).toBe(false)
    expect(existsSync(overridesFile())).toBe(false)
    expect(existsSync(path.join(mocks.userDataDir, 'cron-logs.jsonl'))).toBe(false)
    expect(mocks.registerBitableSync).toHaveBeenCalled()
    expect(mocks.registerAutoBackup).toHaveBeenCalled()
  })

  it('文件缺失时不抛错(空数据重置回归锚)', async () => {
    mocks.resetSpy.mockReturnValue(0)
    await expect(factoryResetAll()).resolves.toBeUndefined()
    expect(mocks.resetSpy).toHaveBeenCalledTimes(1)
  })

  // batch166: 出厂重置必须把"其余用户数据"也清掉,否则重置后仍残留
  // MCP 服务器配置(含 env 密钥)、Agent 覆盖、渠道状态与收到的文件。
  it('MCP 配置 / Agent 覆盖 / 渠道状态与收到的文件一并清除', async () => {
    mocks.resetSpy.mockReturnValue(0)
    const mcpFile = path.join(mocks.userDataDir, 'mcp.user.yaml')
    const agentsFile = path.join(mocks.userDataDir, 'agents.user.yaml')
    const weixinState = path.join(mocks.userDataDir, 'channels', 'weixin', 'state', 'cursor.json')
    const channelFile = path.join(mocks.userDataDir, 'channels', 'qq', 'files', 'a.jpg')
    const feishuFile = path.join(mocks.userDataDir, 'feishu-files', 'b.jpg')
    for (const f of [mcpFile, agentsFile, weixinState, channelFile, feishuFile]) {
      await fsp.mkdir(path.dirname(f), { recursive: true })
      await fsp.writeFile(f, 'x')
    }

    await factoryResetAll()

    for (const f of [mcpFile, agentsFile, weixinState, channelFile, feishuFile]) {
      expect(existsSync(f), `重置后仍残留: ${f}`).toBe(false)
    }
  })
})

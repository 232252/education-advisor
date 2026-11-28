// =============================================================
// factory-reset — 旧位置数据库必须一并清除
//
// 缺陷: 旧库迁移是 copyFileSync 不删源;重置只删新路径,
// 重启时 legacy 存在且新库缺失 → 整库复制回来,班级/聊天复活,
// 违背"清空"承诺。契约: 重置后 legacy 库(含 wal/shm)不残留。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  dir: '',
}))

const tmpDir = path.join(fileTmpDir(), `factory-legacy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? state.dir : ''),
    isPackaged: false,
    setLoginItemSettings: vi.fn(),
  },
}))
vi.mock('../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
  setLogLevel: vi.fn(),
}))
vi.mock('../../src/main/services/db-service', () => ({
  dbService: { close: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { shutdown: vi.fn() },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { ready: vi.fn(async () => {}), clearAll: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: {
    reset: vi.fn(),
    flush: vi.fn(async () => {}),
    getSettings: vi.fn(() => ({ general: { minimizeToTray: false, logLevel: 'info' } })),
  },
}))
vi.mock('../../src/main/services/cron-service', () => ({
  cronService: {
    registerBitableSync: vi.fn(),
    registerAutoBackup: vi.fn(),
    // batch165: 出厂重置先清内存定时任务再删文件
    resetScheduleStateForFactoryReset: vi.fn(() => 0),
  },
}))
vi.mock('../../src/main/services/channels/adapters/feishu/connection', () => ({
  feishuBotService: { stop: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/channels/adapters/dingtalk/connection', () => ({
  dingtalkBotService: { stop: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/channels/adapters/wecom/connection', () => ({
  wecomBotService: { stop: vi.fn(async () => {}) },
}))
vi.mock('../../src/main/services/theme-service', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../../src/main/services/tray-service', () => ({ updateTray: vi.fn() }))
vi.mock('../../src/main/services/agent/class-context', () => ({
  invalidateClassContextCache: vi.fn(),
}))
// 强制新旧库路径分离(测试环境默认两者重合,打不中迁移残留缺陷):
// 新库在 userData/app-data/,旧库残留仍在 userData 根。
vi.mock('../../src/main/services/paths', () => ({
  getAppPaths: () => {
    const root = path.join(state.dir, 'app-data')
    return {
      appDataDir: root,
      dbPath: path.join(root, 'workstation.db'),
      academicsDir: path.join(root, 'academics'),
      gradingDir: path.join(root, 'grading'),
      profilesDir: path.join(root, 'profiles'),
      userSkillsDir: path.join(root, 'skills'),
      memoryDir: path.join(root, 'memory'),
      eaaDataDir: path.join(state.dir, 'eaa-data'),
    }
  },
  resolveAppDataDir: () => path.join(state.dir, 'app-data'),
}))

import { factoryResetAll } from '../../src/main/services/factory-reset'
import { getAppPaths } from '../../src/main/services/paths'

beforeAll(async () => {
  state.dir = tmpDir
  await fsp.mkdir(tmpDir, { recursive: true })
})

afterAll(async () => {
  try {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
})

describe('factoryResetAll — 旧库清理', () => {
  it('重置后 userData 旧位置 workstation.db(含 wal/shm)不残留', async () => {
    const paths = getAppPaths()
    const legacy = path.join(tmpDir, 'workstation.db')
    // 预置:新路径有库 + 旧位置有迁移残留
    await fsp.mkdir(path.dirname(paths.dbPath), { recursive: true })
    await fsp.writeFile(paths.dbPath, 'new-db')
    await fsp.writeFile(legacy, 'legacy-db')
    await fsp.writeFile(`${legacy}-wal`, 'legacy-wal')
    await fsp.writeFile(`${legacy}-shm`, 'legacy-shm')

    await factoryResetAll()

    await expect(fsp.access(legacy)).rejects.toThrow()
    await expect(fsp.access(`${legacy}-wal`)).rejects.toThrow()
    await expect(fsp.access(`${legacy}-shm`)).rejects.toThrow()
    await expect(fsp.access(paths.dbPath)).rejects.toThrow()
  })
})
// batch 113 — regenerateToken 重启失败不得假报成功
// 缺陷: start() 内部吞错只写 lastError,regenerateToken 无条件 {success:true};
// 重启失败后旧网关已停、新令牌已落库,UI 显示"已重新生成"但未监听。
// 修复: sync 后按监听意愿检查 handle,应监听而未监听返回 {success:false,error}。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(() => path.join(fileTmpDir(), 'webui-regen-test')),
  getSettings: vi.fn(),
  getSecret: vi.fn(() => ''),
  setSecret: vi.fn(),
  deleteSecret: vi.fn(),
  startWebUiGateway: vi.fn(),
  openExternalUrl: vi.fn(),
  loadTlsFromFiles: vi.fn(() => null),
  ensureWebUiTls: vi.fn(async () => ({
    material: { cert: 'c', key: 'k' },
    fingerprintSha256: 'fp-256',
  })),
  listListenUrls: vi.fn(() => ['http://127.0.0.1:18765/?t=abc']),
  listDirectAccess: vi.fn(() => ({ loopback: [], lanIpv4: ['192.168.1.5'], lanIpv6: [] })),
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath, isPackaged: false },
}))

vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: {
    ready: async () => {},
    // batch250:服务在 keystore 加载落定前不铸令牌、不起网关;这里的起点是「已加载」
    loaded: true,
    getSecret: mocks.getSecret,
    setSecret: mocks.setSecret,
    deleteSecret: mocks.deleteSecret,
  },
}))

vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: mocks.getSettings },
}))

vi.mock('../../src/main/services/webui/gateway', () => ({
  startWebUiGateway: mocks.startWebUiGateway,
}))

vi.mock('../../src/main/services/webui/tls', () => ({
  ensureWebUiTls: mocks.ensureWebUiTls,
  loadTlsFromFiles: mocks.loadTlsFromFiles,
  listListenUrls: mocks.listListenUrls,
  listDirectAccess: mocks.listDirectAccess,
}))

vi.mock('../../src/main/utils/open-external', () => ({
  openExternalUrl: mocks.openExternalUrl,
}))

import { webUiService } from '../../src/main/services/webui-service'

function settings(overrides: Record<string, unknown> = {}) {
  return {
    general: {
      webUiMode: 'always',
      webUiPort: 18765,
      webUiProtocol: 'http',
      webUiBind: 'lan',
      webUiIpv6: true,
      webUiTlsCertPath: '',
      webUiTlsKeyPath: '',
      timezone: 'UTC',
      ...overrides,
    },
  }
}

function gatewayHandle(port: number) {
  return { port, close: vi.fn(async () => {}) }
}

describe('webUiService.regenerateToken — 失败信封', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getSettings.mockReturnValue(settings())
    mocks.startWebUiGateway.mockImplementation(async (o: { port: number }) => gatewayHandle(o.port))
  })

  afterEach(async () => {
    await webUiService.shutdown()
  })

  it('重启失败(非 EADDRINUSE)→ success:false 带错误(缺陷形态: 恒 true)', async () => {
    await webUiService.syncFromSettings()
    expect(webUiService.getStatus().listening).toBe(true)
    mocks.startWebUiGateway.mockImplementation(async () => {
      const err = new Error('listen EINVAL') as NodeJS.ErrnoException
      err.code = 'EINVAL'
      throw err
    })
    const r = await webUiService.regenerateToken()
    expect(r.success).toBe(false)
    expect(r.error).toContain('EINVAL')
    expect(webUiService.getStatus().listening).toBe(false)
  })

  it('重启成功 → success:true(回归锚)', async () => {
    await webUiService.syncFromSettings()
    const r = await webUiService.regenerateToken()
    expect(r.success).toBe(true)
    expect(webUiService.getStatus().listening).toBe(true)
  })

  it('mode=off 不应监听 → 令牌已更新仍 success:true(不属失败)', async () => {
    mocks.getSettings.mockReturnValue(settings({ webUiMode: 'off' }))
    await webUiService.syncFromSettings()
    const r = await webUiService.regenerateToken()
    expect(r.success).toBe(true)
    expect(webUiService.getStatus().listening).toBe(false)
  })
})
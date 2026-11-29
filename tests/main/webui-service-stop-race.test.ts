// =============================================================
// batch 181 — WebUI 网关:启动在途时"关闭"名存实亡(关掉之后才起来)
//
// 缺陷:stop() 只看 this.handle,不等在途 start。教师在设置里把 WebUI 改回
// 「关闭」(或定时时段刚好结束、点重新生成令牌触发重启)时若正赶上网关启动中:
//   - stop 看到 handle 还是 null → 直接返回"没在监听";
//   - start 随后完成并赋值 this.handle → **网关照旧在监听**。
// 安全影响:教师以为局域网访问已关闭,实际端口仍然暴露(还可能绑定 lan/all)。
//
// 契约:stop 必须等在途 start 落定再关;并发 start 共享同一次启动;
// 关停后 handle 为 null(queryStatus/listening=false)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const defaults = {
    general: {
      webUiMode: 'always',
      webUiPort: 18765,
      webUiProtocol: 'http',
      webUiBind: 'loopback',
      webUiIpv6: false,
      timezone: 'Asia/Shanghai',
      webUiScheduleStart: '08:00',
      webUiScheduleEnd: '22:00',
      webUiScheduleDays: [1, 2, 3, 4, 5],
    },
  }
  return {
    settings: structuredClone(defaults) as Record<string, unknown>,
    reset() {
      mocks.settings = structuredClone(defaults)
    },
    secrets: {} as Record<string, string>,
    gatewayCloseCalls: 0,
    gatewayStartCalls: 0,
    startGate: { promise: Promise.resolve(), release: () => {} } as {
      promise: Promise<void>
      release: () => void
    },
    gateStart: false,
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TEMP || '/tmp'}/webui-service-test`, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/utils/open-external', () => ({ openExternalUrl: vi.fn() }))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => mocks.settings },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: {
    // batch250:服务在 keystore 加载落定前不铸令牌、不起网关;这里的起点是「已加载」
    ready: async () => {},
    loaded: true,
    getSecret: (key: string) => mocks.secrets[key] ?? null,
    setSecret: (key: string, value: string) => {
      mocks.secrets[key] = value
    },
  },
}))
vi.mock('../../src/main/services/paths', () => ({ resolveAppDataDir: () => '/tmp/webui-data' }))
vi.mock('../../src/main/services/webui/tls', () => ({
  ensureWebUiTls: async () => ({
    key: Buffer.from('k'),
    cert: Buffer.from('c'),
    fingerprintSha256: 'fp',
  }),
  listDirectAccess: () => [],
  listListenUrls: () => ['http://127.0.0.1:18765'],
  loadTlsFromFiles: () => null,
}))
vi.mock('../../src/main/services/webui/gateway', () => ({
  startWebUiGateway: async () => {
    mocks.gatewayStartCalls += 1
    if (mocks.gateStart) await mocks.startGate.promise
    return {
      port: 18765,
      protocol: 'http',
      bind: 'loopback',
      close: async () => {
        mocks.gatewayCloseCalls += 1
      },
    }
  },
}))

const { webUiService } = await import('../../src/main/services/webui-service')

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((r) => {
    release = r
  })
  return { promise, release }
}

describe('WebUI — stop 与在途 start 交叉', () => {
  it('启动在途时关闭:等启动落定后立即关掉(修复前网关留在监听)', async () => {
    mocks.reset()
    mocks.gateStart = true
    mocks.gatewayStartCalls = 0
    mocks.gatewayCloseCalls = 0
    const gate = deferred()
    mocks.startGate = gate

    const starting = webUiService.syncFromSettings()
    await new Promise((r) => setTimeout(r, 10))
    expect(mocks.gatewayStartCalls).toBe(1)

    // 用户把模式改回关闭 → 触发 stop
    mocks.settings = {
      general: { ...(mocks.settings.general as Record<string, unknown>), webUiMode: 'off' },
    }
    const stopping = webUiService.syncFromSettings()
    gate.release()
    await Promise.all([starting, stopping])

    mocks.gateStart = false
    // 关键:网关必须已被关掉(修复前 close 从未调用、listening 仍为 true)
    expect(mocks.gatewayCloseCalls).toBeGreaterThanOrEqual(1)
    expect(webUiService.getStatus().listening).toBe(false)
  })

  it('并发 syncFromSettings 只启动一次网关(共享在途启动)', async () => {
    mocks.reset()
    mocks.gateStart = true
    mocks.gatewayStartCalls = 0
    const gate = deferred()
    mocks.startGate = gate

    const a = webUiService.syncFromSettings()
    const b = webUiService.syncFromSettings()
    gate.release()
    await Promise.all([a, b])
    mocks.gateStart = false
    expect(mocks.gatewayStartCalls).toBeLessThanOrEqual(1)

    // 清理:关掉,避免影响其它用例
    mocks.settings = {
      general: { ...(mocks.settings.general as Record<string, unknown>), webUiMode: 'off' },
    }
    await webUiService.syncFromSettings()
  })
})

// =============================================================
// batch 191 — 连接中心 IM 的 prepare/release 并发竞态(挂载泄漏)
//
// 缺陷:prepareDshImEducationLaunch 没有在途互斥。双击打开连接中心、或在面板
// 关闭尚未完成时立即重开,会并发触发两次 prepare:
//   - 两次各自 release → mountEaaAgentTools → 后者覆盖模块级 held,
//     前一次的 EAA 工具挂载(端点 + skill 目录)永久泄漏,没人 release;
//   - release 与在途 prepare 交叉时:release 看到 held=null 直接返回,prepare 随后
//     完成并把 mount 记回 held —— 教师已关闭连接中心,端点却仍挂着。
//
// 契约:并发 prepare 共享同一次准备(mount 只调一次);release 会等在途准备落定
// 再撤,保证关闭面板后确实没有遗留挂载。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  mountCalls: 0,
  releaseCalls: 0,
  mountGate: { promise: Promise.resolve(), release: () => {} } as {
    promise: Promise<void>
    release: () => void
  },
  gateMount: false,
  reset() {
    mocks.mountCalls = 0
    mocks.releaseCalls = 0
    mocks.gateMount = false
  },
}))

vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TEMP || '/tmp'}/im-education-test`, isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))
vi.mock('../../src/main/services/agent/class-context', () => ({
  getClassContextSection: async () => '',
}))
vi.mock('../../src/main/services/agent/memory-service', () => ({
  memoryService: { getMemorySection: () => '' },
}))
vi.mock('../../src/main/services/agent/privacy-guard', () => ({
  assertPrivacyReadyForRun: () => {},
  isAutoAnonymizeEnabled: () => false,
  PrivacyGuard: class {},
}))
vi.mock('../../src/main/services/agent/tools', () => ({ selectSkillsForRun: () => [] }))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: {
    getAgent: async () => ({
      name: '主协调',
      role: 'main',
      description: '',
      soulContent: '',
      rulesContent: '',
      capabilities: [],
    }),
    buildMainSurfaceTools: async () => [{ name: 'tool-a' }],
    getProjectContext: () => '',
    getSharedRules: () => '',
  },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ chat: {} }) },
}))
vi.mock('../../src/main/services/dsh/dsh-model-catalog', () => ({
  ensureDshCatalogReady: async () => {},
}))
vi.mock('../../src/main/services/dsh/dsh-model-settings', () => ({
  getDshCurrentRoute: () => null,
  syncDshCredentialRoutes: () => {},
}))
vi.mock('../../src/main/services/dsh/im-bot-model', () => ({
  credentialedRouteIds: () => [],
  fillUnsetBotModels: () => {},
  imExposesReadImage: () => false,
  listedBotModels: () => [],
}))
vi.mock('../../src/main/services/dsh/im-instructions', () => ({
  composeImInstructions: () => 'instructions',
}))
vi.mock('../../src/main/services/dsh/im-preset', () => ({
  ensureEaaImPresetPatch: () => 'preset-patch',
}))
vi.mock('../../src/main/services/dsh/provider-patch', () => ({
  dshProviderRouting: () => ({ profiles: {}, envNames: {} }),
  dshSubprocessEnv: () => ({}),
  providersToDeclare: () => [],
}))
vi.mock('../../src/main/services/dsh/provider-profile-patch', () => ({
  profileRouteFill: () => ({}),
  readLlmProviders: () => [],
  syncUncataloguedRouteModels: () => {},
  withProfileCredentialRefs: (envNames: Record<string, string>) => envNames,
}))
vi.mock('../../src/main/services/dsh/runtime', () => ({
  describeConfiguredRouteModel: () => '',
  getConfiguredDshBin: () => '/bin/dsh',
  getDshRuntimeCwd: () => '/tmp',
}))
vi.mock('../../src/main/services/dsh/skill-mount', () => ({
  dshVisibleSkillDir: () => '/tmp/skills/im',
  ensureEaaSkillPatch: () => 'skill-patch',
  materializeDshSkills: () => {},
}))
vi.mock('../../src/main/services/dsh/tool-bridge', () => ({
  ensureActiveEaaToolBridge: async () => {},
  mountEaaAgentTools: async () => {
    mocks.mountCalls += 1
    if (mocks.gateMount) await mocks.mountGate.promise
    return {
      toolNameMap: {},
      pluginEndpoints: {},
      release: async () => {
        mocks.releaseCalls += 1
      },
    }
  },
  pluginProcessEnv: () => ({}),
}))

const { prepareDshImEducationLaunch, releaseDshImEducationLaunch } = await import(
  '../../src/main/services/dsh/im-education'
)

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((r) => {
    release = r
  })
  return { promise, release }
}

beforeEach(async () => {
  mocks.reset()
  // 清理上一用例可能遗留的挂载
  await releaseDshImEducationLaunch()
  mocks.releaseCalls = 0
})

describe('im-education — prepare/release 并发', () => {
  it('并发两次 prepare 共享同一次准备:mount 只调一次', async () => {
    const gate = deferred()
    mocks.gateMount = true
    mocks.mountGate = gate

    const p1 = prepareDshImEducationLaunch({ patchDir: '/tmp/patch' })
    const p2 = prepareDshImEducationLaunch({ patchDir: '/tmp/patch' })
    gate.release()
    const [r1, r2] = await Promise.all([p1, p2])

    expect(mocks.mountCalls).toBe(1)
    expect(r1).toEqual(r2)
  })

  it('准备在途时 release:等准备落定后撤掉挂载(不遗留端点)', async () => {
    const gate = deferred()
    mocks.gateMount = true
    mocks.mountGate = gate

    const preparing = prepareDshImEducationLaunch({ patchDir: '/tmp/patch' })
    const releasing = releaseDshImEducationLaunch()
    gate.release()
    await Promise.all([preparing, releasing])

    // release 必须在 prepare 完成后真正撤掉挂载
    expect(mocks.mountCalls).toBe(1)
    expect(mocks.releaseCalls).toBe(1)
  })

  it('串行回归锚:准备后再释放各发生一次', async () => {
    mocks.gateMount = false
    await prepareDshImEducationLaunch({ patchDir: '/tmp/patch' })
    await releaseDshImEducationLaunch()
    expect(mocks.mountCalls).toBe(1)
    expect(mocks.releaseCalls).toBe(1)
  })
})

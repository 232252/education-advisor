// =============================================================
// AgentService — loadAgents + updateAgent/toggleAgent 成功与校验分支
// (既有 agent-service.test.ts 只覆盖 not-found 分支;本文件向 constructor
//  钉住的 resources/config 写入最小 agents.yaml,驱动真实加载后的更新面:
//  capabilities/mcpServers 字符串数组校验(R6-1)、override 透传、
//  listAgents 聚合、hasAgent 语义)
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { deferred } from './helpers/deferred'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/** batch231: 把下一笔 atomicWrite 卡在「已开写、没落盘」,复现在途写盘(一次性) */
const writeGate = vi.hoisted(() => ({
  hold: null as null | { entered: () => void; release: Promise<void> },
}))
let releaseHeld: (() => void) | null = null
vi.mock('../../src/main/utils/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/utils/atomic-write')>()
  return {
    ...actual,
    async atomicWrite(
      filePath: string,
      data: string | Buffer,
      encoding?: BufferEncoding,
    ): Promise<void> {
      const hold = writeGate.hold
      if (hold) {
        writeGate.hold = null
        hold.entered()
        await hold.release
      }
      await actual.atomicWrite(filePath, data, encoding)
    },
  }
})
afterEach(() => {
  // 用例半路断了也要放行:卡着的写盘会把写盘链后面的(含 shutdown 的等待)一起拖住
  releaseHeld?.()
  releaseHeld = null
  writeGate.hold = null
})

// AgentService 的 constructor 在 import 期就读 process.resourcesPath 定配置目录:先钉到本文件专属的假目录,文件跑完还原。
// 返回值就是 constructor 钉住的那个目录 —— 下面的 beforeAll 要往里写 agents.yaml
const fakeResources = await vi.hoisted(
  async () => (await import('./helpers/fake-resources')).pinFakeResourcesPath(),
)

const mocks = vi.hoisted(() => ({
  userDataDir: '',
  // import 阶段被问到 userData 时还没定下来:给一个本文件目录下的位置,别让源码回落到系统临时目录里的
  // 固定名字目录(settings-service 的 ea-settings-fallback-userdata,没人清)
  getPath: vi.fn((n: string) => (n === 'userData' ? mocks.userDataDir || path.join(fileTmpDir(), 'early-user-data') : '')),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))

const tmpRoot = path.join(fileTmpDir(), `agent-svc-upd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
const userDataDir = path.join(tmpRoot, 'userData')
vi.mock('@earendil-works/pi-agent-core', () => ({ Agent: class {} }))
vi.mock('@earendil-works/pi-ai/compat', () => ({
  getEnvApiKey: vi.fn(() => ''),
  getModel: vi.fn(),
  getModels: vi.fn(() => []),
  getProviders: vi.fn(() => []),
  streamSimple: vi.fn(),
}))
vi.mock('./compaction-helper', () => ({ compactAgentMessages: vi.fn() }))
vi.mock('./cron-service', () => ({
  cronService: {
    setAgentRunner: vi.fn(),
    syncAgentSchedules: vi.fn(() => new Map()),
    getNextRunAt: vi.fn(() => undefined),
  },
}))
vi.mock('./db-service', () => ({ dbService: {} }))
vi.mock('./eaa-tools', () => ({ getToolsByCapability: vi.fn(() => []) }))
vi.mock('./file-tools', () => ({ allFileTools: [] }))
vi.mock('./keystore-service', () => ({
  keystoreService: { getApiKey: vi.fn(() => ''), getSecret: vi.fn(() => '') },
}))
vi.mock('./settings-service', () => ({
  settingsService: { getSettings: vi.fn(() => ({})) },
}))
vi.mock('./skill-service', () => ({
  skillService: { listSkills: vi.fn(() => []) },
}))
vi.mock('./utility-tools', () => ({ allUtilityTools: [] }))

import { agentService } from '../../src/main/services/agent-service'

beforeAll(async () => {
  mocks.userDataDir = userDataDir
  Object.defineProperty(process, 'resourcesPath', {
    value: path.join(tmpRoot, 'resources'),
    configurable: true,
  })
  await fsp.mkdir(userDataDir, { recursive: true })
  // 关键时序: constructor 在模块导入期已用 hoisted 阶段的 resourcesPath
  // (fakeResources) 求值 configDir — beforeAll 再改 resourcesPath 无效。
  // 因此 yaml 必须写到 constructor 钉住的路径下。
  const configDir = path.join(fakeResources, 'config')
  await fsp.mkdir(configDir, { recursive: true })
  await fsp.writeFile(
    path.join(configDir, 'agents.yaml'),
    [
      'agents:',
      '  - id: test-agent',
      '    name: 测试员',
      '    role: tester',
      '    description: 测试用',
      '    enabled: true',
      '    model_tier: low_cost',
      '    capabilities: [read]',
      '    schedule:',
      '      cron: "0 9 * * 1"',
      '  - id: plain-agent',
      '    name: 无调度',
      '    enabled: true',
      '',
    ].join('\n'),
    'utf-8',
  )
  await agentService.loadAgents()
})

afterAll(async () => {
  try {
    await fsp.rm(tmpRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  vi.restoreAllMocks()
})

describe('loadAgents', () => {
  it('加载 yaml 条目并映射字段', () => {
    expect(agentService.hasAgent('test-agent')).toBe(true)
    expect(agentService.hasAgent('plain-agent')).toBe(true)
  })

  it('hasAgent: 未加载/空串/非字符串 → false', () => {
    expect(agentService.hasAgent('ghost')).toBe(false)
    expect(agentService.hasAgent('')).toBe(false)
    expect(agentService.hasAgent(undefined as never)).toBe(false)
  })

  it('listAgents: 映射 status 默认 idle', () => {
    const list = agentService.listAgents()
    const a = list.find((x) => x.id === 'test-agent')
    expect(a).toMatchObject({ name: '测试员', enabled: true, status: 'idle' })
  })
})

describe('updateAgent 校验分支(真实已加载 agent)', () => {
  it('capabilities 非数组 → 拒绝且不落 override', () => {
    const r = agentService.updateAgent('test-agent', {
      capabilities: 'read' as never,
    })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/capabilities/)
  })

  it('mcpServers 含非字符串项 → 拒绝(R6-1)', () => {
    const r = agentService.updateAgent('test-agent', {
      mcpServers: ['ok', 123] as never,
    })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/mcpServers/)
  })

  it('合法 patch → 成功并透传 override 持久化', () => {
    const r = agentService.updateAgent('test-agent', {
      description: '更新后描述',
      modelTier: 'high_quality',
      mcpServers: ['fs'],
    })
    expect(r.success).toBe(true)
    const detail = agentService.listAgents().find((x) => x.id === 'test-agent')
    expect(detail).toMatchObject({ description: '更新后描述', modelTier: 'high_quality' })
  })

  it('不存在的 agent → 拒绝', () => {
    expect(agentService.updateAgent('ghost', { name: 'x' }).success).toBe(false)
  })

  // batch273: name / description / modelTier 原来不校验 —— 空名、非文本、拼错的档位直接写进配置;
  // 且逐字段「查一个改一个」,后面的字段校验失败时前面的已经改进内存(界面提示保存失败,名字却变了;
  // override 没落盘,重启又变回去)。契约:先全部校验,再统一落地。
  it('name 空白 / 非字符串 → 拒绝,名字不变', () => {
    const before = agentService.listAgents().find((x) => x.id === 'test-agent')?.name
    const blank = agentService.updateAgent('test-agent', { name: '   ' })
    expect(blank.success).toBe(false)
    expect(blank.error).toMatch(/名称/)
    expect(agentService.updateAgent('test-agent', { name: 42 as never }).success).toBe(false)
    expect(agentService.listAgents().find((x) => x.id === 'test-agent')?.name).toBe(before)
  })

  it('description 非文本 → 拒绝', () => {
    const r = agentService.updateAgent('test-agent', { description: { x: 1 } as never })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/描述/)
  })

  it('modelTier 不在两档里(拼错的 high-quality)→ 拒绝,而不是悄悄当成省钱的档', () => {
    const r = agentService.updateAgent('test-agent', { modelTier: 'high-quality' as never })
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/档位/)
    expect(agentService.listAgents().find((x) => x.id === 'test-agent')?.modelTier).not.toBe(
      'high-quality',
    )
  })

  it('后面的字段校验失败时,前面的字段也不许落地(失败不留半截修改)', () => {
    const before = agentService.listAgents().find((x) => x.id === 'test-agent')?.name
    const r = agentService.updateAgent('test-agent', {
      name: '改了一半',
      capabilities: 'bad' as never,
    })
    expect(r.success).toBe(false)
    expect(agentService.listAgents().find((x) => x.id === 'test-agent')?.name).toBe(before)
  })

  it('合法的 name 去掉首尾空白后落地', () => {
    expect(agentService.updateAgent('test-agent', { name: '  新名字  ' }).success).toBe(true)
    expect(agentService.listAgents().find((x) => x.id === 'test-agent')?.name).toBe('新名字')
  })
})

describe('toggleAgent(真实已加载 agent)', () => {
  it('禁用后 enabled 翻转,再启用恢复', () => {
    expect(agentService.toggleAgent('plain-agent', false).success).toBe(true)
    expect(agentService.listAgents().find((x) => x.id === 'plain-agent')?.enabled).toBe(false)
    expect(agentService.toggleAgent('plain-agent', true).success).toBe(true)
    expect(agentService.listAgents().find((x) => x.id === 'plain-agent')?.enabled).toBe(true)
  })

  it('未加载 fs 时 agents.user.yaml 不存在也不报错(容错)', () => {
    expect(fs.existsSync(path.join(userDataDir, 'agents.user.yaml.done'))).toBe(false)
  })
})

describe('shutdown 收尾(batch231;放在最后 —— shutdown 之后服务不可再用)', () => {
  it('关停前等在途的覆盖写盘落定:刚点过的启停不随进程退出丢掉', async () => {
    const entered = deferred()
    const release = deferred()
    writeGate.hold = { entered: () => entered.resolve(), release: release.promise }
    expect(agentService.toggleAgent('plain-agent', false).success).toBe(true) // 覆盖写盘:开写、卡住
    await entered.promise
    releaseHeld = () => release.resolve()

    let done = false
    const shutdown = agentService.shutdown().then(() => {
      done = true
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(done, '在途写盘还卡着,shutdown 已经返回了').toBe(false)

    release.resolve()
    releaseHeld = null
    await shutdown
    expect(done).toBe(true)
  })
})

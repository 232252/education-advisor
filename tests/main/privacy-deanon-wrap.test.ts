// =============================================================
// batch 35 — 回域还原须长名优先 + wrapTool 不得污染共享单例
// ① deanonymize 按 Map 插入序替换,S_100 先于 S_1000 命中 →
//    S_1000→王小明0 还原错名(anonymize 有长名优先,deanonymize 漏)。
// ② wrapTool 原地改写共享单例 execute → 旧 guard 闭包残留+链式叠加。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const bridgeMock = vi.hoisted(() => ({
  execute: vi.fn(),
  hasPrivacyPassword: vi.fn(),
  getPrivacyPasswordEpoch: vi.fn(() => 0),
}))
const settingsMock = vi.hoisted(() => ({
  getSettings: vi.fn(() => ({ privacy: { enabled: false, autoAnonymize: false } })),
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: bridgeMock }))
vi.mock('../../src/main/services/settings-service', () => ({ settingsService: settingsMock }))

import {
  invalidatePrivacyGuardCache,
  PrivacyGuard,
} from '../../src/main/services/agent/privacy-guard'

beforeEach(() => {
  invalidatePrivacyGuardCache()
})

// S_100 排在 S_1000 之前(插入序),触发短名先命中
const LIST_OUTPUT = {
  mappings: [
    { entityType: 'S', pseudonym: 'S_100', realName: '王小明' },
    { entityType: 'S', pseudonym: 'S_1000', realName: '第一千名学生' },
  ],
}

async function makeGuard(): Promise<PrivacyGuard> {
  bridgeMock.execute.mockResolvedValue({ success: true, data: LIST_OUTPUT, stderr: '', exitCode: 0 })
  return PrivacyGuard.create()
}

describe('deanonymize — 长名优先', () => {
  it('S_1000 不被 S_100 抢先命中', async () => {
    const g = await makeGuard()
    expect(g.deanonymize('S_1000来了')).toBe('第一千名学生来了')
    expect(g.deanonymize('S_100来了')).toBe('王小明来了')
  })
})

describe('wrapTool — 不污染共享单例', () => {
  it('包装后原工具 execute 不被改写', async () => {
    const g = await makeGuard()
    const originalExecute = vi.fn(async () => '王小明')
    const sharedTool = { execute: originalExecute }
    const wrapped = g.wrapTool(sharedTool)
    // 原单例 execute 保持不变(克隆包装)
    expect(sharedTool.execute).toBe(originalExecute)
    expect(wrapped).not.toBe(sharedTool)
    // 包装件正常工作
    const r = await wrapped.execute('id', {})
    expect(r).toBe('S_100')
  })
})
// =============================================================
// batch 34 — 隐私化名正则须支持 ≥3 位数字
// Rust format!("{}_{:03}") 是最小宽度,第 1000 个学生生成 S_1000(4 位),
// 原 \d{3} 精确三位 → 解析跳过 → 该批学生真名明文发 LLM、回域不还原。
// 契约: S_1000 等 ≥3 位化名正常解析与双向替换。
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

const LIST_OUTPUT = {
  mappings: [
    { entityType: 'S', pseudonym: 'S_001', realName: '王小明' },
    { entityType: 'S', pseudonym: 'S_1000', realName: '第一千名学生' },
    { entityType: 'P', pseudonym: 'P_012', realName: '李女士' },
  ],
}

describe('PrivacyGuard — ≥3 位化名解析', () => {
  it('S_1000(4 位)正常解析,双向替换不遗漏', async () => {
    bridgeMock.execute.mockResolvedValue({ success: true, data: LIST_OUTPUT, stderr: '', exitCode: 0 })
    const g = await PrivacyGuard.create()
    expect(g.mappingCount).toBe(3)
    expect(g.anonymize('第一千名学生来了')).toBe('S_1000来了')
    expect(g.deanonymize('S_1000来了')).toBe('第一千名学生来了')
  })
})
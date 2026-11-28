// batch 115 — 快照解析 num() 正则跨行吞数
// `加分: 暂无\n扣分: 2次` 时 num('加分') 的 [^\d]* 越过换行抓到扣分的 2
// → 快照写"加分2次"假数据进飞书表。修复: 限制行内匹配 [^\d\n]*。

import { fileTmpDir } from './helpers/temp-dir'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPath: vi.fn((n: string) => (n === 'userData' ? path.join(fileTmpDir(), 'eaa-snap-line') : '')),
  execute: vi.fn(),
}))

vi.mock('electron', () => ({ app: { getPath: mocks.getPath, isPackaged: false } }))
vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: { execute: mocks.execute } }))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: vi.fn(() => ({ feishu: {} })) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getSecret: vi.fn(() => ''), ready: async () => {} },
}))

import { composeSnapshotMessage } from '../../src/main/services/cron/bitable-sync'

describe('composeSnapshotMessage — 行边界', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('加分无值不得跨行抓扣分的数字(缺陷形态: 加分2次假数据)', async () => {
    mocks.execute.mockResolvedValue({
      success: true,
      data: '事件数: 5\n加分: 暂无\n扣分: 2次',
    })
    const msg = await composeSnapshotMessage()
    expect(msg).toContain('有效事件5条')
    expect(msg).not.toContain('加分2次')
    expect(msg).toContain('扣分2次')
  })

  it('完整数字表格行为不变(回归锚)', async () => {
    mocks.execute.mockResolvedValue({
      success: true,
      data: '事件数: 12\n加分: 8次\n扣分: 4次',
    })
    const msg = await composeSnapshotMessage()
    expect(msg).toContain('有效事件12条')
    expect(msg).toContain('加分8次')
    expect(msg).toContain('扣分4次')
  })

  it('事件数缺值降级占位(回归锚)', async () => {
    mocks.execute.mockResolvedValue({ success: true, data: '加分: 3次' })
    const msg = await composeSnapshotMessage()
    expect(msg).toContain('snapshot unavailable')
  })
})
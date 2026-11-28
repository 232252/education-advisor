// =============================================================
// batch 96 — QQ/微信/钉钉投递缓存伪 LRU(wecom batch30 已修,三引擎漏网)
// deliveries 注释称 LRU 但 get 不重插,FIFO 逐出: >256 条长任务
// 早插入但仍待回复的投递被逐出 → sendText/createSession 抛
// "投递信息已失效"。契约: getDelivery 命中刷新热度(delete+set)。
// 直接戳私有方法验证缓存语义(与 wecom-delivery-lru.test 同模式)。
// =============================================================

import { fileTmpDir } from '../helpers/temp-dir'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn((n: string) => join(fileTmpDir(), 'lru-parity', n)), isPackaged: false },
  powerMonitor: new EventEmitter(),
  BrowserWindow: class {},
}))
vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))
vi.mock('../../../src/main/services/channels/bridge/agent-runner', () => ({
  runAgentStreaming: vi.fn(),
  runAgentAndCollect: vi.fn(),
}))
vi.mock('../../../src/main/services/channels/bridge/command-context', () => ({
  createCommandContext: () => ({}),
}))

import { qqBotService } from '../../../src/main/services/channels/adapters/qq/connection'
import { weixinBotService } from '../../../src/main/services/channels/adapters/weixin/connection'
import { dingtalkBotService } from '../../../src/main/services/channels/adapters/dingtalk/connection'

type CacheSvc = {
  deliveries: Map<string, unknown>
  rememberDelivery: (id: string, d: unknown) => void
  getDelivery?: (id: string) => unknown
}

function assertTrueLru(svc: CacheSvc, makeDelivery: (tag: string) => unknown): void {
  svc.deliveries.clear()
  svc.rememberDelivery('msg-A', makeDelivery('A'))
  svc.rememberDelivery('msg-B', makeDelivery('B'))
  // 访问 msg-A → LRU 须刷新热度(顺序变 [B, A]);FIFO 实现无 getDelivery 或不重插
  expect(typeof svc.getDelivery).toBe('function')
  const got = svc.getDelivery?.('msg-A')
  expect(got).toBeTruthy()
  expect([...svc.deliveries.keys()]).toEqual(['msg-B', 'msg-A'])
  // 再插 255 条: 总 257 > 256 逐 1 条 — LRU 逐 msg-B,保留近期访问的 msg-A
  for (let i = 1; i <= 255; i++) svc.rememberDelivery(`msg-${i}`, makeDelivery(String(i)))
  expect(svc.deliveries.has('msg-A')).toBe(true)
  expect(svc.deliveries.has('msg-B')).toBe(false)
  expect(svc.deliveries.size).toBeLessThanOrEqual(256)
}

describe('QQ — 投递缓存真 LRU', () => {
  it('getDelivery 刷新热度,逐最久未用而非最久插入', () => {
    assertTrueLru(qqBotService as unknown as CacheSvc, (tag) => ({
      kind: 'c2c',
      openid: `u-${tag}`,
      msgId: `m-${tag}`,
    }))
  })
})

describe('微信 — 投递缓存真 LRU', () => {
  it('getDelivery 刷新热度,逐最久未用而非最久插入', () => {
    assertTrueLru(weixinBotService as unknown as CacheSvc, (tag) => ({
      toUserId: `u-${tag}@wx`,
      contextToken: `ctx-${tag}`,
    }))
  })
})

describe('钉钉 — 投递缓存真 LRU', () => {
  it('getDelivery 刷新热度,逐最久未用而非最久插入', () => {
    assertTrueLru(dingtalkBotService as unknown as CacheSvc, (tag) => ({
      sessionWebhook: `https://hook.test/${tag}`,
      conversationType: '1',
      senderStaffId: `staff-${tag}`,
    }))
  })
})
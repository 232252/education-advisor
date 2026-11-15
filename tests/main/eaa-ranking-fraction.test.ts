// =============================================================
// batch 32 — ranking 小数 N 不得 floor 成 0 返回空榜
// n=0.5 通过校验(只拒负/非有限),Math.floor→0 传 CLI `ranking 0`
// 返回空,而 n=0 契约是全量。Dashboard 传小数即空榜。
// 契约: 正小数 floor 后钳 ≥1。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown> | unknown>()
const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  onWriteCommand: vi.fn(),
  invalidateStudentsCacheNow: vi.fn(),
  prefillScoreCacheFromRanking: vi.fn(),
  setInvalidateStudentsCacheFn: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  app: { getPath: vi.fn(() => 'C:/tmp/eaa-ranking-test'), isPackaged: false },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute, onWriteCommand: mocks.onWriteCommand },
}))
vi.mock('../../src/main/ipc/eaa/cache', () => ({
  invalidateStudentsCacheNow: mocks.invalidateStudentsCacheNow,
  prefillScoreCacheFromRanking: mocks.prefillScoreCacheFromRanking,
  setInvalidateStudentsCacheFn: mocks.setInvalidateStudentsCacheFn,
}))

import { TtlLruCache } from '../../src/main/services/eaa-cache'
import { registerSystemHandlers } from '../../src/main/ipc/eaa/handlers-system'
import * as IPC from '@shared/ipc-channels'

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  mocks.execute.mockResolvedValue({ success: true, data: [] })
  registerSystemHandlers({
    staticCache: new TtlLruCache<unknown>({ ttlMs: 30_000, maxEntries: 32 }),
    scoreCache: new TtlLruCache<unknown>({ ttlMs: 3_000, maxEntries: 64 }),
    setStaticCacheIfSuccess: () => {},
  })
})

async function callRanking(n?: number): Promise<void> {
  const fn = handlers.get(IPC.IPC_EAA_RANKING)
  if (!fn) throw new Error('ranking handler not registered')
  await fn({} as never, n)
}

describe('ranking — 小数 N 钳制', () => {
  it('n=0.5 → 传 CLI ranking 1(不 floor 成 0 返回空)', async () => {
    await callRanking(0.5)
    expect(mocks.execute).toHaveBeenCalledWith({ command: 'ranking', args: ['1'] })
  })

  it('n=0 → 全量(不回归)', async () => {
    await callRanking(0)
    expect(mocks.execute).toHaveBeenCalledWith({ command: 'ranking', args: ['100000'] })
  })

  it('n=3 → ranking 3(不回归)', async () => {
    await callRanking(3)
    expect(mocks.execute).toHaveBeenCalledWith({ command: 'ranking', args: ['3'] })
  })
})
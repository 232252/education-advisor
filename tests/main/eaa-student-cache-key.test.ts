// =============================================================
// batch 32 — score/history 缓存键不得串档
// sanitizeName 放行冒号:学生名 "hist:张三" 的 score 缓存键与
// "张三" 的 history 键 `hist:张三` 碰撞,3s 内 history 命中返回
// score 对象(错误形状当成功)。契约: 两类缓存键命名空间隔离。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown> | unknown>()
const mocks = vi.hoisted(() => ({ execute: vi.fn() }))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  app: { getPath: vi.fn(() => 'C:/tmp/eaa-student-key-test'), isPackaged: false },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute },
}))

import { TtlLruCache } from '../../src/main/services/eaa-cache'
import { registerStudentHandlers } from '../../src/main/ipc/eaa/handlers-students'
import * as IPC from '@shared/ipc-channels'

let scoreCache: TtlLruCache<unknown>

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  scoreCache = new TtlLruCache<unknown>({ ttlMs: 3_000, maxEntries: 64 })
  registerStudentHandlers({ scoreCache, invalidateStudentsCache: vi.fn() })
})

async function call<T>(channel: string, name: string): Promise<T> {
  const fn = handlers.get(channel)
  if (!fn) throw new Error('handler not registered: ' + channel)
  return (await fn({} as never, name)) as T
}

describe('score/history 缓存键隔离', () => {
  it('学生名 hist:张三 的 score 不污染 张三 的 history', async () => {
    const scoreResult = { success: true, data: { score: 100 } }
    const historyResult = { success: true, data: { events: [] } }
    mocks.execute.mockImplementation(async ({ command }: { command: string }) =>
      command === 'score' ? scoreResult : historyResult,
    )
    // 先查 "hist:张三" 的 score(缓存键若无前缀即为 hist:张三)
    await call(IPC.IPC_EAA_SCORE, 'hist:张三')
    // 再查 "张三" 的 history(键 hist:张三)→ 不得命中上面的 score 缓存
    const hist = await call<{ data: { events?: unknown[]; score?: number } }>(
      IPC.IPC_EAA_HISTORY,
      '张三',
    )
    expect(hist.data.events).toBeDefined()
    expect(hist.data.score).toBeUndefined()
    // history 必须真实执行(未被 score 缓存顶替)
    expect(mocks.execute).toHaveBeenCalledWith({ command: 'history', args: ['张三'] })
  })
})
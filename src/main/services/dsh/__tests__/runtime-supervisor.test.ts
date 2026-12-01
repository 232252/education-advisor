import { EventEmitter } from 'node:events'
import type { StreamEvent } from '@shared/types/ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RECONNECT_DELAYS_MS } from '../../channels/adapters/_shared/reconnect'
import type {
  DshChatStreamParams,
  DshClientLike,
  DshNotification,
  DshProcessExit,
  DshSubscriptionLike,
  DshSupervisorEvent,
} from '../runtime'
import { DshRuntime } from '../runtime'

class Subscription implements DshSubscriptionLike {
  private readonly waiters: Array<{
    resolve: (notification: DshNotification) => void
    reject: (error: Error) => void
  }> = []
  private closed = false

  constructor(private readonly filter: (notification: DshNotification) => boolean) {}

  next(): Promise<DshNotification> {
    if (this.closed) return Promise.reject(new Error('subscription closed'))
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  deliver(notification: DshNotification): void {
    if (this.closed || !this.filter(notification)) return
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve(notification)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('subscription closed'))
  }
}

class FakeClient implements DshClientLike {
  readonly initParams: unknown[] = []
  readonly prompts: Array<{ sessionId: string; blocks: readonly unknown[] }> = []
  readonly resumed: string[] = []
  readonly workingDirectories: Array<{ sessionId: string; path: string }> = []
  readonly subscriptions: Subscription[] = []
  closeCalls = 0
  autoComplete = true
  private readonly exitListeners = new Set<(exit: DshProcessExit) => void>()
  private releaseInitialize: (() => void) | null = null

  constructor(private readonly gateInitialize = false) {}

  async initialize(params: unknown): Promise<unknown> {
    this.initParams.push(params)
    if (this.gateInitialize)
      await new Promise<void>((resolve) => (this.releaseInitialize = resolve))
    return { serverInfo: { name: 'fake', version: '0' } }
  }

  release(): void {
    this.releaseInitialize?.()
  }

  async resumeSession(sessionId: string): Promise<void> {
    this.resumed.push(sessionId)
  }

  async setWorkingDirectory(sessionId: string, path: string): Promise<string> {
    this.workingDirectories.push({ sessionId, path })
    return path
  }

  async prompt(sessionId: string, blocks: readonly unknown[]): Promise<unknown> {
    this.prompts.push({ sessionId, blocks })
    if (this.autoComplete) {
      queueMicrotask(() => {
        this.subscriptions.at(-1)?.deliver({
          method: 'session.event',
          params: {
            sessionId,
            event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
          },
        } as unknown as DshNotification)
      })
    }
    return { messageId: 'm' }
  }

  subscribe(filter: (notification: DshNotification) => boolean): DshSubscriptionLike {
    const subscription = new Subscription(filter)
    this.subscriptions.push(subscription)
    return subscription
  }

  onProcessExit(listener: (exit: DshProcessExit) => void): () => void {
    this.exitListeners.add(listener)
    return () => this.exitListeners.delete(listener)
  }

  crash(code = 1): void {
    for (const listener of [...this.exitListeners]) listener({ code, signal: null })
  }

  async close(): Promise<void> {
    this.closeCalls += 1
    for (const subscription of this.subscriptions) subscription.close()
  }
}

const params = (content = '新的问题', sessionKey?: string): DshChatStreamParams => ({
  providerId: 'p',
  modelId: 'm',
  messages: [{ role: 'user', content }],
  ...(sessionKey ? { sessionKey, workingDirectory: '/workspace/project' } : {}),
})

async function collect(stream: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

async function flushMicrotasks(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('DshRuntime supervisor', () => {
  it('崩溃使进行中的运行明确失败，退避后按原路由/会话意图重建且不重放 prompt', async () => {
    vi.useFakeTimers()
    const created: FakeClient[] = []
    const events: DshSupervisorEvent[] = []
    const runtime = new DshRuntime({
      provider: 'route-a',
      model: 'model-a',
      maxTokens: 2048,
      reasoningEffort: 'high',
      createClient: async () => {
        const client = new FakeClient()
        client.autoComplete = created.length !== 0
        created.push(client)
        return client
      },
      onSupervisorEvent: (event) => events.push(event),
    })
    const stream = runtime.chatStream(params('可能已提交写操作', 'agent-main'))
    expect((await stream.next()).value?.type).toBe('start')
    const pendingEvent = stream.next()
    await flushMicrotasks()
    expect(created[0].prompts).toHaveLength(1)

    created[0].crash(9)
    await expect(pendingEvent).rejects.toThrow('不会自动重放已提交操作')
    expect(runtime.supervisorState).toMatchObject({ phase: 'backoff', generation: 1, attempt: 1 })
    expect(events.map((event) => event.type)).toEqual(['starting', 'ready', 'exit', 'backoff'])

    await vi.advanceTimersByTimeAsync(DEFAULT_RECONNECT_DELAYS_MS[0])
    expect(runtime.supervisorState).toMatchObject({ phase: 'ready', generation: 2, attempt: 1 })
    expect(created).toHaveLength(2)
    expect(created[1].initParams[0]).toEqual({
      cwd: expect.any(String),
      provider: 'route-a',
      model: 'model-a',
      maxTokens: 2048,
      reasoningEffort: 'high',
    })
    expect(events).toContainEqual({ type: 'ready', generation: 2 })

    await collect(runtime.chatStream(params('新的问题', 'agent-main')))
    expect(created[0].prompts).toHaveLength(1) // 旧 prompt 不重放
    expect(created[1].prompts).toHaveLength(1)
    expect(created[1].resumed).toEqual([created[0].prompts[0].sessionId])
    expect(created[1].workingDirectories).toEqual([
      { sessionId: created[0].prompts[0].sessionId, path: '/workspace/project' },
    ])
    expect(created[1].prompts[0].blocks).toEqual([{ type: 'text', text: '新的问题' }])
    await runtime.dispose()
  })

  it('连续崩溃受 reconnect backoff 上限约束，耗尽后不继续刷进程', async () => {
    vi.useFakeTimers()
    const created: FakeClient[] = []
    const events: DshSupervisorEvent[] = []
    const runtime = new DshRuntime({
      provider: 'p',
      model: 'm',
      createClient: async () => {
        const client = new FakeClient()
        created.push(client)
        return client
      },
      onSupervisorEvent: (event) => events.push(event),
    })

    for (let attempt = 1; attempt <= DEFAULT_RECONNECT_DELAYS_MS.length + 1; attempt += 1) {
      await collect(runtime.chatStream(params(`turn-${attempt}`)))
      const current = created.at(-1)
      if (!current) throw new Error('fake client was not created')
      current.crash(attempt)
      if (attempt <= DEFAULT_RECONNECT_DELAYS_MS.length) {
        expect(runtime.supervisorState.phase).toBe('backoff')
        await vi.advanceTimersByTimeAsync(DEFAULT_RECONNECT_DELAYS_MS[attempt - 1])
      }
    }
    expect(runtime.supervisorState).toMatchObject({
      phase: 'failed',
      attempt: DEFAULT_RECONNECT_DELAYS_MS.length,
    })
    expect(events.filter((event) => event.type === 'exhausted')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(created).toHaveLength(DEFAULT_RECONNECT_DELAYS_MS.length + 1)

    // 用户再次发起调用是一个新的恢复意图，可以重开一轮有限的退避预算。
    await collect(runtime.chatStream(params('manual-retry')))
    expect(created).toHaveLength(DEFAULT_RECONNECT_DELAYS_MS.length + 2)
    expect(runtime.supervisorState.phase).toBe('ready')
    await runtime.dispose()
  })

  it('生产 SDK 接缝：监听 HarnessClient.child 的 exit 并触发重建', async () => {
    vi.useFakeTimers()
    const first = new FakeClient()
    Object.defineProperty(first, 'child', { value: new EventEmitter() })
    Object.defineProperty(first, 'onProcessExit', { value: undefined })
    const child = (first as unknown as { child: EventEmitter }).child
    let calls = 0
    const runtime = new DshRuntime({
      provider: 'p',
      model: 'm',
      createClient: async () => (++calls === 1 ? first : new FakeClient()),
    })
    await collect(runtime.chatStream(params()))
    child.emit('exit', 7, null)
    expect(runtime.supervisorState).toMatchObject({ phase: 'backoff', generation: 1, attempt: 1 })
    await vi.advanceTimersByTimeAsync(DEFAULT_RECONNECT_DELAYS_MS[0])
    expect(runtime.supervisorState).toMatchObject({ phase: 'ready', generation: 2 })
    expect(calls).toBe(2)
    await runtime.dispose()
  })

  it('旧 generation 的握手完成不能覆盖已经恢复的新代状态', async () => {
    vi.useFakeTimers()
    const first = new FakeClient(true)
    const second = new FakeClient()
    let calls = 0
    const runtime = new DshRuntime({
      provider: 'p',
      model: 'm',
      createClient: async () => (++calls === 1 ? first : second),
    })
    const starting = (runtime as unknown as { start(): Promise<DshClientLike> }).start()
    await flushMicrotasks()
    first.crash(2)
    await vi.advanceTimersByTimeAsync(DEFAULT_RECONNECT_DELAYS_MS[0])
    expect(runtime.supervisorState).toMatchObject({ phase: 'ready', generation: 2 })

    first.release()
    await expect(starting).rejects.toThrow('子进程已退出')
    expect(runtime.supervisorState).toMatchObject({ phase: 'ready', generation: 2 })
    expect(first.closeCalls).toBeGreaterThan(0)
    await runtime.dispose()
  })
})

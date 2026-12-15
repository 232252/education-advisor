// =============================================================
// dsh-runtime-gate — 「随包运行组件解压完成」的闸门, 带上结果
//
// 背景(2026-12-15):打包态的模型目录在首次启动解压完才指过去。原来的闸门只是一个
// Promise<void>,解压失败也被吞成「过了」——等它的调用拿不到原因,不等它的调用
// (列服务商)在解压完成前读到空目录。真机复现:全新安装第 5 秒进模型页,
// 「没有匹配的服务商」,解压完也不恢复,要点「刷新」才出来。
// 契约:
//  ① 没设闸门(开发态 / 单测): 立刻回 idle, 不用等;
//  ② 解压没完成: pending, waitForDshRuntimeReady 等到它结束或等满上限;
//  ③ 结束: ready(带 root)或 failed(带原因); 任务自己抛错也算 failed;
//  ④ waitForDshRuntime 照旧「等到结束就过」, 失败也不拦——它守的是「入口文件在不在」。
// =============================================================

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDshRuntimeState,
  resetDshRuntimeGate,
  retryDshRuntime,
  setDshRuntimeGate,
  waitForDshRuntime,
  waitForDshRuntimeReady,
} from '../dsh-runtime-gate'

type GateResult = { ok: true; root: string } | { ok: false; error: string }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 闸门的状态在任务结束后的下一拍才落:设完等到它确实失败了再往下 */
async function failGate(
  reason: GateResult | Error,
  retry?: () => Promise<GateResult>,
): Promise<void> {
  setDshRuntimeGate(
    reason instanceof Error
      ? Promise.reject<GateResult>(reason)
      : Promise.resolve<GateResult>(reason),
    retry,
  )
  await vi.waitFor(() => expect(getDshRuntimeState().state).toBe('failed'))
}

describe('dsh-runtime-gate', () => {
  afterEach(() => {
    vi.useRealTimers()
    resetDshRuntimeGate()
  })

  // ---- 解压失败后「再解一次」:界面上的「重试」才真的能成 ----

  it('解压失败后 retryDshRuntime 再跑一轮: 试成了回 ready; 成了之后没什么可重试', async () => {
    const retry = vi.fn<() => Promise<GateResult>>().mockResolvedValueOnce({ ok: true, root: '/z' })
    await failGate({ ok: false, error: 'ENOSPC' }, retry)

    expect(await retryDshRuntime()).toEqual({ state: 'ready', root: '/z' })
    expect(retry).toHaveBeenCalledTimes(1)
    expect(getDshRuntimeState()).toEqual({ state: 'ready', root: '/z' })
    expect(retryDshRuntime()).toBeNull()
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('再试一轮还是失败: 回 failed, 还能接着再试', async () => {
    const retry = vi
      .fn<() => Promise<GateResult>>()
      .mockResolvedValue({ ok: false, error: '还是不行' })
    await failGate(new Error('第一次'), retry)

    expect(await retryDshRuntime()).toEqual({ state: 'failed', error: '还是不行' })
    expect(await retryDshRuntime()).toEqual({ state: 'failed', error: '还是不行' })
    expect(retry).toHaveBeenCalledTimes(2)
  })

  it('再解的这一轮还没完: 闸门是 pending, 等它出结果', async () => {
    const again = deferred<GateResult>()
    const retry = vi.fn(() => again.promise)
    await failGate({ ok: false, error: 'x' }, retry)

    let settled: unknown
    const waiting = retryDshRuntime()?.then((state) => {
      settled = state
      return state
    })
    await Promise.resolve()
    expect(settled).toBeUndefined()
    expect(getDshRuntimeState()).toEqual({ state: 'pending' })

    again.resolve({ ok: true, root: '/again' })
    expect(await waiting).toEqual({ state: 'ready', root: '/again' })
  })

  it('没给重试的办法 / 还没失败过: retryDshRuntime 回 null, 不动闸门', async () => {
    setDshRuntimeGate(Promise.resolve<GateResult>({ ok: false, error: 'x' }))
    expect(retryDshRuntime()).toBeNull()

    const task = deferred<GateResult>()
    const retry = vi.fn<() => Promise<GateResult>>()
    setDshRuntimeGate(task.promise, retry)
    expect(retryDshRuntime()).toBeNull()
    expect(getDshRuntimeState()).toEqual({ state: 'pending' })

    task.resolve({ ok: true, root: '/ok' })
    await vi.waitFor(() => expect(getDshRuntimeState().state).toBe('ready'))
    expect(retryDshRuntime()).toBeNull()
    expect(retry).not.toHaveBeenCalled()
  })

  it('没设闸门(开发态 / 单测): 立刻回 idle, 不用等', async () => {
    expect(getDshRuntimeState()).toEqual({ state: 'idle' })
    expect(await waitForDshRuntimeReady(1000)).toEqual({ state: 'idle' })
    await waitForDshRuntime()
  })

  it('解压没完成: 等着; 完成后回 ready 并带 root', async () => {
    const task = deferred<GateResult>()
    setDshRuntimeGate(task.promise)
    expect(getDshRuntimeState()).toEqual({ state: 'pending' })

    let settled: unknown
    const waiting = waitForDshRuntimeReady(60_000).then((state) => {
      settled = state
      return state
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBeUndefined()

    task.resolve({ ok: true, root: '/x/dsh-runtime' })
    expect(await waiting).toEqual({ state: 'ready', root: '/x/dsh-runtime' })
    expect(getDshRuntimeState()).toEqual({ state: 'ready', root: '/x/dsh-runtime' })
  })

  it('解压失败: 回 failed 并带原因; waitForDshRuntime 照旧能过(不把别的调用卡死)', async () => {
    setDshRuntimeGate(
      Promise.resolve<GateResult>({ ok: false, error: '组件压缩包校验失败，请重新安装应用' }),
    )
    expect(await waitForDshRuntimeReady(60_000)).toEqual({
      state: 'failed',
      error: '组件压缩包校验失败，请重新安装应用',
    })
    await expect(waitForDshRuntime()).resolves.toBeUndefined()
  })

  it('解压任务自己抛错: 也算 failed, 原因取错误文字', async () => {
    setDshRuntimeGate(Promise.reject<GateResult>(new Error('ENOSPC: no space left on device')))
    expect(await waitForDshRuntimeReady(60_000)).toEqual({
      state: 'failed',
      error: 'ENOSPC: no space left on device',
    })
  })

  it('失败结果没带原因: 写明「未知原因」, 不留空字符串', async () => {
    setDshRuntimeGate(Promise.resolve<GateResult>({ ok: false, error: '' }))
    expect(await waitForDshRuntimeReady(60_000)).toEqual({
      state: 'failed',
      error: '运行组件解压失败（未知原因）',
    })
  })

  it('等满上限解压还没完: 回 pending, 闸门本身不动', async () => {
    vi.useFakeTimers()
    setDshRuntimeGate(new Promise<GateResult>(() => {}))
    let settled: unknown
    const waiting = waitForDshRuntimeReady(5000).then((state) => {
      settled = state
      return state
    })
    await vi.advanceTimersByTimeAsync(4999)
    expect(settled).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toEqual({ state: 'pending' })
    expect(await waiting).toEqual({ state: 'pending' })
    expect(getDshRuntimeState()).toEqual({ state: 'pending' })
  })

  it('上限设成 0: 一直等到解压结束', async () => {
    vi.useFakeTimers()
    const task = deferred<GateResult>()
    setDshRuntimeGate(task.promise)
    const waiting = waitForDshRuntimeReady(0)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    task.resolve({ ok: true, root: '/y' })
    expect(await waiting).toEqual({ state: 'ready', root: '/y' })
  })
})

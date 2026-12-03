// =============================================================
// useRemoteAccessStatus — 远程访问状态(手机图标入口与弹层共用)
//
// 一个模块级轮询器:几处入口(侧栏底部 / 设置卡标题 / 连接中心弹窗)订阅
// 同一份状态,不各自打 IPC。只有 native-device 能力才轮询——remote:* 通道
// 本来就归这个能力,手机 / 局域网浏览器里既不显示也不请求。
// 弹层关着 15 秒一次,开着 3 秒一次;任何一次失败都保留上一次的状态。
// 最后一个订阅者离开时停下;下一位订阅者到来时从干净状态重新开始,
// 不留过期的「在线」。
// =============================================================

import type { RemoteAccessStatus } from '@shared/remote-protocol'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { getAPI } from '../lib/ipc-client'
import { useWebUiCapability } from '../lib/use-web-ui-capability'

const CLOSED_INTERVAL_MS = 15_000
const OPEN_INTERVAL_MS = 3_000

export interface RemoteAccessSnapshot {
  status: RemoteAccessStatus | null
  /** 最近一次 status() 的错误;null 表示正常。失败时保留上一次的 status。 */
  error: string | null
}

const EMPTY: RemoteAccessSnapshot = { status: null, error: null }

let snapshot: RemoteAccessSnapshot = EMPTY
const subscribers = new Set<() => void>()
let liveViews = 0
let timer: number | null = null
let inFlight = false

function emit(next: RemoteAccessSnapshot): void {
  snapshot = next
  for (const notify of subscribers) notify()
}

/** 动作(start / pair / revoke / stop)刚返回的状态立刻发布,不等下一次轮询。 */
export function publishRemoteAccessStatus(status: RemoteAccessStatus): void {
  emit({ status, error: null })
}

async function refresh(): Promise<void> {
  if (inFlight) return
  inFlight = true
  try {
    const status = await getAPI().remoteAccess.status()
    emit({ status, error: null })
  } catch (error) {
    emit({
      status: snapshot.status,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    inFlight = false
  }
}

function reschedule(): void {
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
  if (subscribers.size === 0) return
  const interval = liveViews > 0 ? OPEN_INTERVAL_MS : CLOSED_INTERVAL_MS
  timer = window.setInterval(() => void refresh(), interval)
}

function subscribe(notify: () => void): () => void {
  if (subscribers.size === 0) snapshot = EMPTY
  subscribers.add(notify)
  void refresh()
  reschedule()
  return () => {
    subscribers.delete(notify)
    reschedule()
  }
}

function getSnapshot(): RemoteAccessSnapshot {
  return snapshot
}

function getServerSnapshot(): RemoteAccessSnapshot {
  return EMPTY
}

/** 远程访问状态;没有 native-device 能力(手机 / 局域网浏览器)时不轮询,恒为空。 */
export function useRemoteAccessStatus(): RemoteAccessSnapshot {
  const nativeDevice = useWebUiCapability('native-device')
  // 没能力就根本不订阅:useSyncExternalStore 总会调用 subscribe,所以在这里按能力位短路。
  const subscribeIfCapable = useCallback(
    (notify: () => void) => (nativeDevice ? subscribe(notify) : () => {}),
    [nativeDevice],
  )
  return useSyncExternalStore(
    subscribeIfCapable,
    nativeDevice ? getSnapshot : getServerSnapshot,
    getServerSnapshot,
  )
}

/** 弹层打开期间把轮询提到 3 秒并立刻刷新一次。 */
export function useRemoteAccessLivePolling(): void {
  useEffect(() => {
    liveViews += 1
    void refresh()
    reschedule()
    return () => {
      liveViews -= 1
      reschedule()
    }
  }, [])
}

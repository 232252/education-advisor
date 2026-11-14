// =============================================================
// 内部工具函数（从 agent-service.ts 抽出，纯重构零行为变化）
// =============================================================

/** 给 Promise 加超时（避免 waitForIdle hang） */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  // 防呆: NaN/负数/Infinity 会被 setTimeout 当 0/1ms → 立即超时误杀正常等待,
  // Infinity 还会溢出 32 位。非法 ms 直接拒绝,不静默立即超时。
  if (!Number.isFinite(ms) || ms <= 0) {
    return Promise.reject(new Error('timeout ms must be a positive finite number'))
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`))
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

// =============================================================
// 测试用的小工具:一个可以外部 resolve 的 promise(复现「在途 / 卡住」的状态)。
//
// 用法:
//   const entered = deferred<void>()
//   const release = deferred<void>()
//   // 被测流程走到某一步时 entered.resolve();测试里 await entered.promise 确认「已到达」,
//   // 再 release.resolve() 放行 —— 在途状态不再靠 sleep 猜。
// =============================================================

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

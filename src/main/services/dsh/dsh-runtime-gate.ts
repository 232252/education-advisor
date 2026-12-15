// =============================================================
// dsh-runtime-gate — 「随包运行组件解压完成」的闸门, 带上结果
//
// 打包态的 dsh 入口与官方模型目录都在首次启动才从随包 zip 解出来(app-lifecycle)。
// 原来的闸门只是一个 Promise<void>:解压失败也被吞成「过了」——等它的调用拿不到原因,
// 不等它的调用(列服务商、列模型)在解压完成前读到空目录。
// 2026-12-15 真机复现:全新安装第 5 秒进模型页,「没有匹配的服务商」,解压完也不恢复。
//
// - waitForDshRuntime: 等到解压任务结束就过, 失败也不拦(它守的是「入口文件在不在」,
//   真缺了由第一次 AI 调用带着 dsh 的原始错误报出来);
// - waitForDshRuntimeReady: 给「结果取决于解压成功」的调用用, 回 idle / ready /
//   failed(带原因) / pending(等满上限还没完)。
// 不依赖 electron:单测跑在 node 里。
// =============================================================

/** 解压任务的结果(与 bundled-archive 的 EnsureArchiveResult 同形, 这里只取用得到的两个字段) */
export interface DshRuntimeGateResult {
  ok: boolean
  root?: string
  error?: string
}

export type DshRuntimeState =
  | { state: 'idle' }
  | { state: 'pending' }
  | { state: 'ready'; root?: string }
  | { state: 'failed'; error: string }

let gate: Promise<void> = Promise.resolve()
let state: DshRuntimeState = { state: 'idle' }
/** 上一次解压失败后「再解一次」的办法(装配时给);没给就只管等结果 */
let retryTask: (() => Promise<DshRuntimeGateResult>) | null = null

export function setDshRuntimeGate(
  pending: Promise<DshRuntimeGateResult>,
  retry?: () => Promise<DshRuntimeGateResult>,
): void {
  state = { state: 'pending' }
  retryTask = retry ?? null
  gate = pending.then(
    (result) => {
      state = result.ok
        ? { state: 'ready', root: result.root }
        : { state: 'failed', error: result.error?.trim() || '运行组件解压失败（未知原因）' }
    },
    (err: unknown) => {
      state = {
        state: 'failed',
        error: err instanceof Error && err.message ? err.message : String(err),
      }
    },
  )
}

/** 单测复位用;运行时只在装配时设一次。 */
export function resetDshRuntimeGate(): void {
  gate = Promise.resolve()
  state = { state: 'idle' }
  retryTask = null
}

/**
 * 上一次解压失败之后, 再解一次(界面上的「重试」):磁盘满之后腾出了空间、组件包被杀毒扣下后放回来,
 * 都不该非要重启应用。没给重试的办法、或上一次没失败 → null。
 * 重新解压期间闸门回到 pending;回的是新一轮的结果。
 */
export function retryDshRuntime(): Promise<DshRuntimeState> | null {
  if (retryTask === null || state.state !== 'failed') return null
  const retry = retryTask
  setDshRuntimeGate(retry(), retry)
  return gate.then(() => state)
}

export function waitForDshRuntime(): Promise<void> {
  return gate.then(() => undefined)
}

export function getDshRuntimeState(): DshRuntimeState {
  return state
}

/**
 * 等解压任务出结果, 最多等 timeoutMs(0 = 一直等)。
 * 没设闸门时立刻回 idle——开发态与单测的目录本来就在仓库里。
 */
export function waitForDshRuntimeReady(timeoutMs: number): Promise<DshRuntimeState> {
  if (state.state !== 'pending') return Promise.resolve(state)
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const settle = (settled: DshRuntimeState) => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve(settled)
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => settle({ state: 'pending' }), timeoutMs)
    }
    void gate.then(
      () => settle(state),
      () => settle(state),
    )
  })
}

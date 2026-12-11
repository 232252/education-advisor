// =============================================================
// grading/transcode/heic-decoder — 主线程一侧: 管线程、等结果、超时 (ADR 0026 第 2 条)
//
// libheif 的 WASM 解码在工作线程里跑, 主线程只等结果:
//   - 线程解完不马上收, 留着给下一张用 (空闲 HEIC_WORKER_IDLE_MS 之后收掉): 每张都新起线程的话,
//     「起线程 + 实例化 wasm」要一两秒, 导入一组照片时这是一大半的等待; 收掉时内存随线程释放;
//   - 超过 HEIC_DECODE_TIMEOUT_MS 就让线程停下, 报「解不开或太大」;
//   - 线程起不来、没回结果就退出, 都换成中文说明 —— 这些话会原样出现在导入失败的提示里,
//     线程的原始报错挂在 cause 上, 只进日志、不进界面。
// 同一个线程一次只解一张 (转码入口已经排了队, 这里再排一道, 直接调这个函数也不会挤)。
// 线程入口是正式构建的第二个产物 (dist/main/heic-worker.cjs); 路径里的 './heic-worker.cjs'
// 要写成字面量, dist-orphans 靠它认出这个产物还有人用。
// =============================================================

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { type HeicDecodeResult, resolveLibheifWasmPath } from './heic-decode-core'
import type { HeicWorkerResponse } from './heic-worker'
import { HEIC_DECODE_TIMEOUT_MS, HEIC_WORKER_IDLE_MS } from './transcode-shared'

export { HEIC_WORKER_IDLE_MS }

export interface HeicWorkerRequest {
  heic: Uint8Array
  /** libheif-js 包里 wasm 文件的位置 */
  wasmPath: string
  /** 主线程等不及了: 跑线程的那一侧收到就把线程停下 */
  signal: AbortSignal
}

/** 解码核心的结果, 外加实际干活的线程号 (0 是主线程) */
export type HeicWorkerResult = HeicDecodeResult & { threadId: number }

export type HeicWorkerRunner = (request: HeicWorkerRequest) => Promise<HeicWorkerResult>

export interface HeicDecodeOptions {
  /** 怎么跑线程 (单测里换成不真跑的) */
  runInWorker?: HeicWorkerRunner
  /** 线程入口的位置; 默认是正式构建的产物 */
  workerPath?: string
  /** wasm 的位置; 默认是 libheif-js 包里的那个 */
  wasmPath?: string
  /** 等多久; 默认 HEIC_DECODE_TIMEOUT_MS */
  timeoutMs?: number
  /** 解完之后线程留多久; 默认 HEIC_WORKER_IDLE_MS */
  idleMs?: number
}

const TIMEOUT_SECONDS = Math.round(HEIC_DECODE_TIMEOUT_MS / 1000)

const tooSlowError = (): Error =>
  new Error(`这张 HEIC 解不开或太大（超过 ${TIMEOUT_SECONDS} 秒还没解完，已停止）`)

/** 给教师看的是中文说明; 线程的原始报错挂在 cause 上 */
function componentFailure(message: string, cause?: unknown): Error {
  return cause === undefined ? new Error(message) : new Error(message, { cause })
}

/** 线程回的消息里挑出成功的那一种; 形状不对的当失败 */
function resultFromMessage(message: unknown): HeicWorkerResult {
  const failure = (): Error => {
    const detail = (message as { message?: unknown } | null)?.message
    return new Error(typeof detail === 'string' && detail ? detail : '这张 HEIC 解不开')
  }
  if (typeof message !== 'object' || message === null) throw failure()
  const { ok, jpeg, width, height, orientationApplied, threadId } =
    message as HeicWorkerResponse & {
      jpeg?: unknown
      width?: unknown
      height?: unknown
      orientationApplied?: unknown
      threadId?: unknown
    }
  if (ok !== true || !(jpeg instanceof Uint8Array)) throw failure()
  if (typeof width !== 'number' || typeof height !== 'number') throw failure()
  return {
    jpeg: Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength),
    width,
    height,
    orientationApplied: typeof orientationApplied === 'number' ? orientationApplied : 0,
    threadId: typeof threadId === 'number' ? threadId : 0,
  }
}

/** 留着的那个线程, 以及正在等它回话的那一张 */
interface LiveWorker {
  worker: Worker
  workerPath: string
  /** 起它时用的 wasm 的位置: 换了位置的不复用 */
  wasmPath: string
  /** 正在解的那一张; 空闲时是 null */
  pending: {
    id: number
    resolve: (result: HeicWorkerResult) => void
    reject: (error: Error) => void
  } | null
  idleTimer: NodeJS.Timeout | null
  /** 线程自己出的事 (起不来 / 退出): 赶在这之后才轮到的那一张直接拿到这个说明, 不白等 */
  failure: Error | null
}

let live: LiveWorker | null = null
let requestSeq = 0
/** 直接调 decodeHeic 的几张也排着队解 */
let chain: Promise<unknown> = Promise.resolve()
const wasmCache = new Map<string, Promise<Uint8Array>>()

/** 读 wasm (按位置缓存)。读不到换成中文说明 —— 这句话会出现在教师眼前的导入失败提示里 */
function loadWasm(wasmPath: string): Promise<Uint8Array> {
  let loaded = wasmCache.get(wasmPath)
  if (!loaded) {
    loaded = readFile(wasmPath).catch(() => {
      throw new Error('HEIC 解码组件加载失败（读不到 libheif 的 wasm 文件）')
    })
    wasmCache.set(wasmPath, loaded)
    // 读失败不留缓存: 下次导入再试 (例如运行时目录后来才就位)
    void loaded.catch(() => wasmCache.delete(wasmPath))
  }
  return loaded
}

/**
 * 收掉一个线程 (已经停了的再 terminate 一次也无妨); 正在等它的那一张按「已收掉」处理。
 * 重复调用没有副作用: live 已经不是它的时候就只管终止。
 */
function retire(entry: LiveWorker, reason?: Error): void {
  if (reason) entry.failure = reason
  if (entry.idleTimer) clearTimeout(entry.idleTimer)
  entry.idleTimer = null
  const pending = entry.pending
  entry.pending = null
  pending?.reject(reason ?? new Error('HEIC 解码线程已收掉'))
  if (live === entry) live = null
  void entry.worker.terminate().catch(() => undefined)
}

function spawn(wasmBinary: Uint8Array, workerPath: string, wasmPath: string): LiveWorker {
  let worker: Worker
  try {
    worker = new Worker(workerPath, { workerData: { wasmBinary } })
  } catch (error) {
    throw componentFailure('HEIC 解码组件出了问题（线程没能运行起来）', error)
  }
  const entry: LiveWorker = {
    worker,
    workerPath,
    wasmPath,
    pending: null,
    idleTimer: null,
    failure: null,
  }
  // 线程起不来 / 抛了没接住的异常 / 没回结果就退出: 正在等的那一张拿到中文说明, 线程收掉。
  // 监听一直挂着 —— 线程是复用的, 第 N 张之后也可能出事。
  worker.on('error', (error) => {
    retire(entry, componentFailure('HEIC 解码组件出了问题（线程没能运行起来）', error))
  })
  worker.on('exit', (code) => {
    retire(entry, new Error(`HEIC 解码组件出了问题（线程意外退出，代码 ${code}）`))
  })
  live = entry
  return entry
}

/** 拿一个能用的线程: 留着的那个还活着、入口也对, 就用它; 否则新起一个 */
async function acquire(wasmPath: string, workerPath: string): Promise<LiveWorker> {
  const kept = live
  const reusable =
    kept !== null &&
    kept.workerPath === workerPath &&
    kept.wasmPath === wasmPath &&
    kept.worker.threadId !== -1 &&
    kept.pending === null
  if (reusable) {
    if (kept.idleTimer) clearTimeout(kept.idleTimer)
    kept.idleTimer = null
    return kept
  }
  if (kept) retire(kept)
  return spawn(await loadWasm(wasmPath), workerPath, wasmPath)
}

/** 发一张过去, 等它回话。线程被收掉 (超时 / 出错 / 退出) 时由 retire 负责拒绝。 */
function decodeOn(entry: LiveWorker, heic: Uint8Array, idleMs: number): Promise<HeicWorkerResult> {
  return new Promise((resolve, reject) => {
    const id = ++requestSeq
    const onMessage = (message: unknown) => {
      const response = message as { id?: unknown } | null
      // 只认这一张的回话 (例如超时收线程之后才回来的那一批)
      if (!response || response.id !== id) return
      entry.worker.off('message', onMessage)
      if (!entry.pending) return
      entry.pending = null
      // 不论这一张解没解开, 线程都没坏: 留着给下一张用, 到空闲时限再收
      entry.idleTimer = setTimeout(() => retire(entry), idleMs)
      entry.idleTimer.unref?.()
      try {
        resolve(resultFromMessage(message))
      } catch (error) {
        reject(error as Error)
      }
    }
    entry.pending = { id, resolve, reject }
    entry.worker.on('message', onMessage)
    entry.worker.postMessage({ id, heic })
  })
}

/**
 * 把一张 HEIC / HEIF 的字节解成 JPEG —— 在工作线程里, 主线程不被占着。
 * @throws {Error} 中文说明的「解不开 / 太大 / 解码组件出了问题」
 */
export async function decodeHeic(
  heic: Uint8Array,
  options: HeicDecodeOptions = {},
): Promise<HeicWorkerResult> {
  const timeoutMs = options.timeoutMs ?? HEIC_DECODE_TIMEOUT_MS
  const idleMs = options.idleMs ?? HEIC_WORKER_IDLE_MS
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // 先报超时、再叫线程停。两句的先后不影响教师看到的话: 这一句是同步拒绝的, 停线程那一路要把
      // 「已收掉」传到排队的那个 promise 上、经过几个微任务才到, 抢不到前面。写成这个顺序只是读起来顺
      reject(tooSlowError())
      controller.abort()
    }, timeoutMs)
  })
  const request: HeicWorkerRequest = {
    heic,
    wasmPath: options.wasmPath ?? resolveLibheifWasmPath(),
    signal: controller.signal,
  }
  const run = chain.then(async (): Promise<HeicWorkerResult> => {
    if (controller.signal.aborted) throw tooSlowError()
    if (options.runInWorker) {
      // 换了自己指定「怎么跑线程」: 留着的那个线程不再被复用 (下一次按默认方式重新起)
      if (live) retire(live)
      return options.runInWorker(request)
    }
    const entry = await acquire(
      request.wasmPath,
      options.workerPath ?? path.join(__dirname, './heic-worker.cjs'),
    )
    if (controller.signal.aborted) {
      retire(entry)
      throw tooSlowError()
    }
    // 线程刚起就出事了 (入口坏了、加载时抛错): 那件事的说明已经记在线程上, 不再把这一张发过去白等
    if (live !== entry || entry.worker.threadId === -1) {
      retire(entry)
      throw entry.failure ?? tooSlowError()
    }
    controller.signal.addEventListener('abort', () => retire(entry), { once: true })
    return decodeOn(entry, heic, idleMs)
  })
  chain = run.catch(() => undefined)
  try {
    return await Promise.race([run, tooSlow])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 留着的解码线程的状态 (诊断与单测用): alive=false 表示没有留着的线程 */
export function heicWorkerStatus(): {
  alive: boolean
  threadId: number | null
  busy: boolean
  /** 挂在「消息」上的监听器个数: 每张解完就摘掉, 空闲时是 0 */
  listeners: number
} {
  return {
    alive: live !== null,
    threadId: live ? live.worker.threadId : null,
    busy: live !== null && live.pending !== null,
    listeners: live ? live.worker.listenerCount('message') : 0,
  }
}

/** 把留着的解码线程收掉 (单测收尾用; 平时靠空闲时限自己收) */
export async function shutdownHeicWorker(): Promise<void> {
  if (live) retire(live)
}

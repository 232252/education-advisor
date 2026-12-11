// =============================================================
// grading/transcode/heic-worker — HEIC 解码的工作线程入口 (ADR 0026 第 2 条)
//
// vite 的第二个入口, 构建成 dist/main/heic-worker.cjs, 由 heic-decoder.ts 起线程时加载。
// 线程启动时从 workerData 里拿到 wasm 的字节, 之后一直等着: 主进程每发来一张 HEIC 就解一张、回一条结果。
// 解完不退出 —— 连着导入一组照片时复用同一线程, 不用每张都重新实例化解码库 (真包里实测这一步要一两秒);
// 什么时候收掉由主进程决定 (空闲到期、超时、出错)。
// 解码本身在 heic-decode-core; 这一层只管线程之间的来往 (parentPort 的消息 ↔ workerData)。
// 在主线程里 import 这个模块 (单测) 时 parentPort 是空的, 不会自己挂监听。
// =============================================================

import { parentPort, threadId, workerData } from 'node:worker_threads'
import { decodeHeicToJpeg } from './heic-decode-core'
import { errorReason } from './transcode-shared'

export interface HeicWorkerRequest {
  /** 主进程给的编号, 回结果时原样带回去 */
  id: number
  heic: Uint8Array
}

/** 回给主线程的: 成功时是解码核心的结果, 外加实际干活的线程号 (0 是主线程); 失败时是一行中文说明 */
export type HeicWorkerResponse =
  | {
      ok: true
      id: number
      jpeg: Uint8Array
      width: number
      height: number
      orientationApplied: number
      threadId: number
    }
  | { ok: false; id: number; message: string }

/**
 * 解一张。不往外抛: 失败压成一行说明带回去。
 * @param wasmBinary libheif 的 wasm 字节 (线程启动时从 workerData 里拿到的); 没有就解不了
 */
export async function runHeicWorkerRequest(
  request: HeicWorkerRequest,
  wasmBinary: Uint8Array | null,
): Promise<HeicWorkerResponse> {
  const id = request?.id
  try {
    if (!(request?.heic instanceof Uint8Array)) {
      return { ok: false, id, message: '这张 HEIC 解不开（没有收到文件内容）' }
    }
    if (!wasmBinary)
      return { ok: false, id, message: 'HEIC 解码组件加载失败（没收到 libheif 的 wasm）' }
    const result = await decodeHeicToJpeg({ heic: request.heic, wasmBinary })
    return {
      ok: true,
      id,
      jpeg: result.jpeg,
      width: result.width,
      height: result.height,
      orientationApplied: result.orientationApplied,
      threadId,
    }
  } catch (error) {
    return { ok: false, id, message: errorReason(error) }
  }
}

const port = parentPort
if (port) {
  const wasmAtStart = (workerData as { wasmBinary?: Uint8Array } | null)?.wasmBinary ?? null
  // 挂着监听线程就不会自己退出; 主进程收它的时候直接 terminate
  port.on('message', (request: HeicWorkerRequest) => {
    void runHeicWorkerRequest(request, wasmAtStart).then(
      (response) => port.postMessage(response),
      (error: unknown) =>
        port.postMessage({ id: request?.id, ok: false, message: errorReason(error) }),
    )
  })
}

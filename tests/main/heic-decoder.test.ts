// =============================================================
// HEIC 解码 — 工作线程一侧 (ADR 0026 第 2 条)
// 缺陷形态: libheif 的 WASM 解码放在主线程里会把界面卡住一两秒; 卡死的文件没有超时;
// 每张照片都新起一个线程的话, 光是「起线程 + 实例化解码库」就要一两秒 (真包里实测占一大半)。
// 契约: 解码在工作线程里跑, 主线程只等结果; 回来的就是解码核心编出的那张 JPEG;
// 线程解完留着复用 (连着导入一组照片不重复付启动的钱), 空闲到期收掉、内存随线程释放;
// 超时就让线程停下、报「解不开或太大」; 线程起不来 / 没回结果就退出, 都报中文说明, 原始报错只挂在 cause 上;
// 直接连着调的排着队解 (不另起线程), 排在后面的到了自己的时限就报超时、轮到时不再拿去解; 只认编号对得上的回话。
// 「真的从线程里解」的用例先用 vite 把线程入口打成 cjs (与正式构建同一种产物) 再起线程。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  HEIC_WORKER_IDLE_MS,
  decodeHeic,
  heicWorkerStatus,
  shutdownHeicWorker,
  type HeicDecodeOptions,
  type HeicWorkerRunner,
} from '../../src/main/services/grading/transcode/heic-decoder'
import { resolveLibheifWasmPath } from '../../src/main/services/grading/transcode/heic-decode-core'
import { runHeicWorkerRequest } from '../../src/main/services/grading/transcode/heic-worker'
import { buildHeicWorker } from './helpers/heic-worker-build'
import { tempDir } from './helpers/temp-dir'

const fixture = (name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/heic', name))

/** 左上 / 右下两块的平均颜色 */
async function twoCorners(jpeg: Buffer): Promise<[number[], number[]]> {
  const meta = await sharp(jpeg).metadata()
  const at = async (left: number, top: number): Promise<number[]> => {
    const { data } = await sharp(jpeg)
      .extract({ left, top, width: 6, height: 6 })
      .raw()
      .toBuffer({ resolveWithObject: true })
    return [data[0], data[1], data[2]]
  }
  return [
    await at(6, 20),
    await at((meta.width ?? 0) - 12, (meta.height ?? 0) - 12),
  ]
}

const near = (actual: number[], expected: number[]): boolean =>
  actual.every((channel, i) => Math.abs(channel - (expected[i] ?? 0)) <= 40)

async function failure(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run()
  } catch (error) {
    return error as Error
  }
  throw new Error('应当失败, 却成功了')
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('decodeHeic — 在工作线程里解 HEIC', () => {
  let workerPath: string
  let scratch: string
  beforeAll(async () => {
    workerPath = await buildHeicWorker()
    scratch = tempDir('ea-heic-worker-', { scope: 'file' })
  })
  afterAll(async () => {
    await shutdownHeicWorker()
  })

  /** 一个收了消息从不回话的线程入口 (「这一张一直在解」) */
  const writeStuckWorker = (): string => {
    const file = path.join(scratch, 'stuck-worker.cjs')
    fs.writeFileSync(
      file,
      "require('node:worker_threads').parentPort.on('message', () => {})\n",
    )
    return file
  }

  /** 一个「多嘴」的线程入口: 每张先回一条编号对不上的, 再回真正的那一条 (3×2 的三个字节) */
  const writeChattyWorker = (name: string): string => {
    const file = path.join(scratch, `${name}.cjs`)
    fs.writeFileSync(
      file,
      [
        "const { parentPort } = require('node:worker_threads')",
        "parentPort.on('message', (request) => {",
        "  parentPort.postMessage({ ok: false, id: request.id + 1000, message: '不是这一张的回话' })",
        '  parentPort.postMessage({',
        '    ok: true,',
        '    id: request.id,',
        '    jpeg: new Uint8Array([255, 216, 255]),',
        '    width: 3,',
        '    height: 2,',
        '    orientationApplied: 0,',
        '    threadId: 1,',
        '  })',
        '})',
        '',
      ].join('\n'),
    )
    return file
  }

  it('真的从线程里解: 夹具转出 64×96 的 JPEG, 四角颜色对, 是在另一个线程里解的', async () => {
    const result = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect([result.width, result.height]).toEqual([64, 96])
    expect(result.orientationApplied).toBe(0)
    // 0 是主线程; 解码确实发生在工作线程里
    expect(result.threadId).toBeGreaterThan(0)
    const meta = await sharp(result.jpeg).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 64, 96])
    const [topLeft, bottomRight] = await twoCorners(result.jpeg)
    expect(near(topLeft, [220, 30, 30]), `左上 ${topLeft}`).toBe(true)
    expect(near(bottomRight, [240, 200, 20]), `右下 ${bottomRight}`).toBe(true)
  })

  it('只有 Exif 方向的夹具: 线程里也按方向转正', async () => {
    const result = await decodeHeic(fixture('quadrant-exifonly6.heic'), { workerPath })
    expect(result.orientationApplied).toBe(6)
    expect([result.width, result.height]).toEqual([64, 96])
  })

  it('解不开的: 线程里报的中文说明原样带出来', async () => {
    const error = await failure(() =>
      decodeHeic(Buffer.from('this is not an image at all'), { workerPath }),
    )
    expect(error.message).toMatch(/^这张 HEIC 解不开/)
  })

  it('连着解几张用同一个线程: 导入一组照片时不重复付「起线程 + 实例化解码库」的那一两秒', async () => {
    const first = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    const second = await decodeHeic(fixture('quadrant-exifonly6.heic'), { workerPath })
    const third = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect(first.threadId).toBeGreaterThan(0)
    expect(second.threadId).toBe(first.threadId)
    expect(third.threadId).toBe(first.threadId)
    expect(second.orientationApplied).toBe(6)
    expect([third.width, third.height]).toEqual([64, 96])
    expect(heicWorkerStatus()).toEqual({ alive: true, threadId: first.threadId, busy: false, listeners: 0 })
  })

  it('中间有一张解不开: 线程照样能用, 不用重起', async () => {
    const first = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    await failure(() => decodeHeic(Buffer.from('not an image at all'), { workerPath }))
    const third = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect(third.threadId).toBe(first.threadId)
  })

  it('空闲超过时限 (默认 20 秒): 线程收掉、内存随线程释放; 再来一张重新起一个', async () => {
    expect(HEIC_WORKER_IDLE_MS).toBe(20_000)
    const first = await decodeHeic(fixture('quadrant.heic'), { workerPath, idleMs: 20 })
    expect(heicWorkerStatus().alive).toBe(true)
    await wait(300)
    expect(heicWorkerStatus()).toEqual({ alive: false, threadId: null, busy: false, listeners: 0 })
    const second = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect(second.threadId).not.toBe(first.threadId)
    expect([second.width, second.height]).toEqual([64, 96])
  })

  it('真的在解的时候超时: 报「解不开或太大」, 那个线程当场收掉, 下一张在新线程里照常解', async () => {
    // 一个收了消息从不回话的线程: 这一张一直在「解」, 到时限。
    // (不能拿真线程配 1 毫秒的时限来造: 线程留着复用之后小图不到 1 毫秒就解完, 时限还没到就成功了)
    const error = await failure(() =>
      decodeHeic(fixture('quadrant.heic'), { workerPath: writeStuckWorker(), timeoutMs: 40 }),
    )
    expect(error.message).toBe('这张 HEIC 解不开或太大（超过 60 秒还没解完，已停止）')
    expect(heicWorkerStatus()).toEqual({ alive: false, threadId: null, busy: false, listeners: 0 })
    const next = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect([next.width, next.height]).toEqual([64, 96])
  })

  it('wasm 文件读不到: 报中文说明, 不是 ENOENT', async () => {
    const error = await failure(() =>
      decodeHeic(fixture('quadrant.heic'), {
        workerPath,
        wasmPath: path.join(scratch, 'no-such.wasm'),
      }),
    )
    expect(error.message).toBe('HEIC 解码组件加载失败（读不到 libheif 的 wasm 文件）')
    expect(heicWorkerStatus().alive).toBe(false)
  })

  it('线程入口加载不起来 (文件不存在): 报「解码组件出了问题」; 原始报错只挂在 cause 上', async () => {
    const error = await failure(() =>
      decodeHeic(fixture('quadrant.heic'), {
        workerPath: path.join(scratch, 'no-such-worker.cjs'),
      }),
    )
    expect(error.message).toBe('HEIC 解码组件出了问题（线程没能运行起来）')
    expect(String((error.cause as Error | undefined)?.message)).toMatch(/no-such-worker/)
    expect(heicWorkerStatus().alive).toBe(false)
    // 这一次失败不留下坏线程: 正常的入口照样能起
    const next = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect([next.width, next.height]).toEqual([64, 96])
  })

  it('线程没回结果就退出了: 报「解码组件出了问题」并带上退出码', async () => {
    const exitWorker = path.join(scratch, 'exit-worker.cjs')
    fs.writeFileSync(exitWorker, "require('node:process').exit(3)\n")
    const error = await failure(() =>
      decodeHeic(fixture('quadrant.heic'), { workerPath: exitWorker }),
    )
    expect(error.message).toBe('HEIC 解码组件出了问题（线程意外退出，代码 3）')
    expect(heicWorkerStatus().alive).toBe(false)
  })

  it('线程里抛了没接住的异常: 报「解码组件出了问题」, 原始报错只在 cause 上', async () => {
    const throwWorker = path.join(scratch, 'throw-worker.cjs')
    fs.writeFileSync(throwWorker, "throw new Error('boom inside worker')\n")
    const error = await failure(() => decodeHeic(fixture('quadrant.heic'), { workerPath: throwWorker }))
    expect(error.message).toBe('HEIC 解码组件出了问题（线程没能运行起来）')
    expect(String((error.cause as Error | undefined)?.message)).toMatch(/boom/)
  })

  it('超过时限时通知线程停下: 把「中止」信号给了跑线程的那一侧', async () => {
    let seen: AbortSignal | undefined
    const neverFinishes: HeicWorkerRunner = async (request) => {
      seen = request.signal
      return new Promise<never>((_, reject) => {
        request.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
      })
    }
    const options: HeicDecodeOptions = { runInWorker: neverFinishes, timeoutMs: 20 }
    const error = await failure(() => decodeHeic(fixture('quadrant.heic'), options))
    expect(error.message).toBe('这张 HEIC 解不开或太大（超过 60 秒还没解完，已停止）')
    expect(seen?.aborted).toBe(true)
  })

  it('只认这一张的回话: 编号对不上的那条不当成结果, 等到编号对得上的那条', async () => {
    const result = await decodeHeic(fixture('quadrant.heic'), { workerPath: writeChattyWorker('chatty') })
    expect([result.width, result.height]).toEqual([3, 2])
    expect([...result.jpeg]).toEqual([255, 216, 255])
    // 编号对不上的那条没把这一张判成失败, 线程也还留着
    expect(heicWorkerStatus().alive).toBe(true)
  })

  it('不等着、连着调两次 (直接调这个函数的): 排在同一个线程上解, 不另起线程', async () => {
    // 从「没有留着的线程」开始: 不然两次都复用同一个留着的线程, 看不出排没排队
    await shutdownHeicWorker()
    const [first, second] = await Promise.all([
      decodeHeic(fixture('quadrant.heic'), { workerPath }),
      decodeHeic(fixture('quadrant-exifonly6.heic'), { workerPath }),
    ])
    expect(first.threadId).toBeGreaterThan(0)
    expect(second.threadId).toBe(first.threadId)
    expect([first.orientationApplied, second.orientationApplied]).toEqual([0, 6])
  })

  it('留着复用的时候, 上一次留下的空闲时限要撤掉 (按最后一次解完的重新算), 不然用到一半被收走', async () => {
    const first = await decodeHeic(fixture('quadrant.heic'), { workerPath, idleMs: 40 })
    const second = await decodeHeic(fixture('quadrant.heic'), { workerPath, idleMs: 5_000 })
    expect(second.threadId).toBe(first.threadId)
    await wait(150)
    // 第一次那个 40 毫秒的时限已经撤了: 现在按第二次的 5 秒算, 线程还在
    expect(heicWorkerStatus().alive).toBe(true)
    await shutdownHeicWorker()
  })

  it('空闲时限默认 20 秒: 解完过一会儿线程还留着 (不是解完就收)', async () => {
    await shutdownHeicWorker()
    await decodeHeic(fixture('quadrant.heic'), { workerPath })
    await wait(150)
    expect(heicWorkerStatus()).toMatchObject({ alive: true, busy: false })
  })

  it('回话说成功了、却没带图回来 (或尺寸不是数字): 当失败处理, 报「解不开」', async () => {
    const lyingWorker = path.join(scratch, 'lying-worker.cjs')
    fs.writeFileSync(
      lyingWorker,
      [
        "const { parentPort } = require('node:worker_threads')",
        "parentPort.on('message', (request) => {",
        '  parentPort.postMessage({ ok: true, id: request.id, width: 3, height: 2 })',
        '})',
        '',
      ].join('\n'),
    )
    const noImage = await failure(() => decodeHeic(fixture('quadrant.heic'), { workerPath: lyingWorker }))
    expect(noImage.message).toBe('这张 HEIC 解不开')

    const lyingSizeWorker = path.join(scratch, 'lying-size-worker.cjs')
    fs.writeFileSync(
      lyingSizeWorker,
      [
        "const { parentPort } = require('node:worker_threads')",
        "parentPort.on('message', (request) => {",
        "  parentPort.postMessage({ ok: true, id: request.id, jpeg: new Uint8Array([255, 216, 255]), width: 'wide', height: 2 })",
        '})',
        '',
      ].join('\n'),
    )
    const badSize = await failure(() => decodeHeic(fixture('quadrant.heic'), { workerPath: lyingSizeWorker }))
    expect(badSize.message).toBe('这张 HEIC 解不开')
  })

  it('前一张卡住、这一张排在后面: 到自己的时限就报「解不开或太大」; 过了时的那一张轮到时不再拿去解', async () => {
    const stuck = decodeHeic(fixture('quadrant.heic'), {
      workerPath: writeStuckWorker(),
      timeoutMs: 60_000,
    })
    const error = await failure(() => decodeHeic(fixture('quadrant.heic'), { workerPath, timeoutMs: 40 }))
    expect(error.message).toBe('这张 HEIC 解不开或太大（超过 60 秒还没解完，已停止）')
    // 第一张还在等它那个不回话的线程: 收掉, 排在后面的那一张这才轮到
    await shutdownHeicWorker()
    await stuck.catch(() => undefined)
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve))
    // 轮到它时它早已超时: 不该再去起线程解 (不然卡过的那一次导入会把后面排着的全白解一遍)
    expect(heicWorkerStatus()).toEqual({ alive: false, threadId: null, busy: false, listeners: 0 })
  })

  it('换了 wasm 的位置、或换了线程入口: 留着的线程不复用, 另起一个', async () => {
    const first = await decodeHeic(fixture('quadrant.heic'), { workerPath })
    const wasmCopy = path.join(scratch, 'libheif-copy.wasm')
    fs.copyFileSync(resolveLibheifWasmPath(), wasmCopy)
    // 入口一样、只是 wasm 换了个位置: 也要另起一个 (线程里的 wasm 是启动时给它的)
    const withCopy = await decodeHeic(fixture('quadrant.heic'), { workerPath, wasmPath: wasmCopy })
    expect(withCopy.threadId).not.toBe(first.threadId)
    expect([withCopy.width, withCopy.height]).toEqual([64, 96])
    const other = await decodeHeic(fixture('quadrant.heic'), {
      workerPath: writeChattyWorker('chatty-for-path-change'),
    })
    expect(other.threadId).not.toBe(withCopy.threadId)
    expect([other.width, other.height]).toEqual([3, 2])
  })

  it('wasm 一时读不到不留在缓存里: 文件后来有了就能用', async () => {
    const lateWasm = path.join(scratch, 'late.wasm')
    const first = await failure(() => decodeHeic(fixture('quadrant.heic'), { workerPath, wasmPath: lateWasm }))
    expect(first.message).toBe('HEIC 解码组件加载失败（读不到 libheif 的 wasm 文件）')
    fs.copyFileSync(resolveLibheifWasmPath(), lateWasm)
    const next = await decodeHeic(fixture('quadrant.heic'), { workerPath, wasmPath: lateWasm })
    expect([next.width, next.height]).toEqual([64, 96])
  })

  it('解完一张就把它挂上的监听器摘掉: 连着解几张, 空闲时不留 (留着的话一次导入几十张会报警)', async () => {
    for (let i = 0; i < 12; i++) await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect(heicWorkerStatus()).toMatchObject({ alive: true, busy: false, listeners: 0 })
  })

  it('换了自己指定「怎么跑线程」之后, 留着的那个线程不再被复用', async () => {
    await decodeHeic(fixture('quadrant.heic'), { workerPath })
    expect(heicWorkerStatus().alive).toBe(true)
    const fake: HeicWorkerRunner = async () => ({
      jpeg: Buffer.alloc(0),
      width: 1,
      height: 1,
      orientationApplied: 0,
      threadId: 0,
    })
    const result = await decodeHeic(fixture('quadrant.heic'), { workerPath, runInWorker: fake })
    expect(result.threadId).toBe(0)
    expect(heicWorkerStatus().alive).toBe(false)
  })
})

describe('runHeicWorkerRequest — 线程那一侧', () => {
  const wasmBinary = fs.readFileSync(resolveLibheifWasmPath())

  it('解码, 回传 JPEG 与尺寸; 编号原样带回 (主进程靠它认出是哪一张的回话)', async () => {
    const response = await runHeicWorkerRequest({ id: 7, heic: fixture('quadrant.heic') }, wasmBinary)
    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect(response.id).toBe(7)
    const meta = await sharp(response.jpeg).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 64, 96])
    expect([response.width, response.height, response.orientationApplied]).toEqual([64, 96, 0])
  })

  it('解不开的: 回传一行中文说明, 编号照带', async () => {
    const response = await runHeicWorkerRequest(
      { id: 8, heic: Buffer.from('this is not an image at all') },
      wasmBinary,
    )
    expect(response).toEqual({
      ok: false,
      id: 8,
      message: '这张 HEIC 解不开（文件可能已损坏，或是 AVIF 这一种不支持的照片）',
    })
  })

  it('没拿到 wasm: 回传中文说明, 不是一句空指针', async () => {
    const response = await runHeicWorkerRequest({ id: 9, heic: fixture('quadrant.heic') }, null)
    expect(response).toEqual({ ok: false, id: 9, message: 'HEIC 解码组件加载失败（没收到 libheif 的 wasm）' })
  })

  it('没收到文件内容 (不是字节数组): 回传中文说明, 不抛空指针', async () => {
    const response = await runHeicWorkerRequest(
      { id: 10, heic: 'not bytes' as unknown as Uint8Array },
      wasmBinary,
    )
    expect(response).toEqual({ ok: false, id: 10, message: '这张 HEIC 解不开（没有收到文件内容）' })
  })
})

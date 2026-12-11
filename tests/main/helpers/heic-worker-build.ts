// =============================================================
// 测试助手: 把 HEIC 解码的工作线程入口 (heic-worker.ts) 打成 cjs, 供用例真的起线程。
//
// 正式构建是 vite.config.main.ts 的第二个入口; 这里用同一套 vite (ssr + lib + cjs) 只打这一个入口,
// 产物形态与 dist/main/heic-worker.cjs 相同。产物落在仓库目录里 (node_modules/.cache 下):
// 线程里按名字 require 的 libheif-js / @napi-rs/canvas 是 external, 得顺着目录往上找到 node_modules,
// 所以不能放系统临时目录; 文件跑完由这里的 afterAll 删除。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import { afterAll } from 'vitest'
import { build } from 'vite'
import { decodeHeic } from '../../../src/main/services/grading/transcode/heic-decoder'

const REPO = path.resolve(import.meta.dirname, '../../..')
const CACHE_ROOT = path.join(REPO, 'node_modules', '.cache')
const WORKER_SOURCE = path.join(
  REPO,
  'src',
  'main',
  'services',
  'grading',
  'transcode',
  'heic-worker.ts',
)

const builtDirs: string[] = []

afterAll(async () => {
  const results = await Promise.allSettled(
    builtDirs.splice(0).map((dir) =>
      fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    ),
  )
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failure) throw failure.reason
}, 60_000)

/** 打好的线程入口 (heic-worker.cjs) 的路径。每个测试文件各打各的, 文件跑完删除。 */
export async function buildHeicWorker(): Promise<string> {
  await fs.promises.mkdir(CACHE_ROOT, { recursive: true })
  const outDir = await fs.promises.mkdtemp(path.join(CACHE_ROOT, 'ea-heic-worker-'))
  builtDirs.push(outDir)
  try {
    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        ssr: true,
        outDir,
        emptyOutDir: true,
        minify: false,
        sourcemap: false,
        lib: {
          entry: WORKER_SOURCE,
          formats: ['cjs'],
          fileName: () => 'heic-worker.cjs',
        },
        rollupOptions: {
          external: ['libheif-js', '@napi-rs/canvas'],
        },
        target: 'node24',
      },
    })
  } catch (error) {
    // logLevel 静默时 vite 只抛一句「Build failed」, 把真正的原因带上
    throw new Error(`打 HEIC 工作线程入口失败: ${(error as Error).message}`, { cause: error })
  }
  return path.join(outDir, 'heic-worker.cjs')
}

type TranscodeModule = typeof import('../../../src/main/services/grading/image-transcode')

/**
 * 给 vi.mock 的工厂用: 转码入口的分流、排队、报错文案都用真的, 只把「线程入口在哪」换成现打的产物。
 *
 *   vi.mock('<到 image-transcode 的相对路径>', async (importOriginal) =>
 *     withBuiltHeicWorker(await importOriginal()),
 *   )
 *
 * 本助手要在测试文件里排在被测模块前面 import: vi.mock 的工厂在第一次 import 被测模块时才执行,
 * 那时本助手必须已经求值完。
 */
export function withBuiltHeicWorker(actual: TranscodeModule): TranscodeModule {
  let built: Promise<string> | undefined
  return {
    ...actual,
    transcodeImageToJpeg: (data, name, deps = {}) =>
      actual.transcodeImageToJpeg(data, name, {
        ...deps,
        decodeHeic:
          deps.decodeHeic ??
          (async (bytes) => [await decodeHeic(bytes, { workerPath: await (built ??= buildHeicWorker()) })]),
      }),
  }
}

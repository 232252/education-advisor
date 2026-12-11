// =============================================================
// 图片转码入口 — 按扩展名分给 HEIC / TIFF 解码器 (ADR 0026 第 1、5、7 条)
// 缺陷形态: 改卷的各个入口各有一份「支持哪些格式」, HEIC / TIFF 在哪一步都被挡在外面。
// 契约: .heic / .heif 走 HEIC 解码 (出一张), .tif / .tiff 走 TIFF 解码 (逐页); 别的扩展名不接;
// 一次只转一张 (同时来几张就排着队); 解不开的报错带上文件名, 是给教师看的中文。
// =============================================================

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { decodeHeic } from '../../src/main/services/grading/transcode/heic-decoder'
import {
  transcodeImageToJpeg,
  type TranscodeDeps,
} from '../../src/main/services/grading/image-transcode'
import { buildHeicWorker } from './helpers/heic-worker-build'

const fixture = (folder: 'heic' | 'tiff', name: string): Buffer =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', folder, name))

describe('transcodeImageToJpeg — 按扩展名分给解码器', () => {
  /** 记下解码器被谁叫过: 「heic:<首字节>」 / 「tiff:<首字节>」 */
  const recorder = (): { deps: Partial<TranscodeDeps>; calls: string[] } => {
    const calls: string[] = []
    return {
      calls,
      deps: {
        decodeHeic: async (data) => {
          calls.push(`heic:${data[0]}`)
          return []
        },
        decodeTiff: async (data) => {
          calls.push(`tiff:${data[0]}`)
          return []
        },
      },
    }
  }

  it('.heic / .heif 交给 HEIC 解码, .tif / .tiff 交给 TIFF 解码 (大小写都行)', async () => {
    const { deps, calls } = recorder()
    for (const name of ['IMG_5878.HEIC', 'photo.heif', 'scan.tif', '扫描件.TIFF']) {
      await transcodeImageToJpeg(Buffer.from([1]), name, deps)
    }
    expect(calls).toEqual(['heic:1', 'heic:1', 'tiff:1', 'tiff:1'])
  })

  it('解出来的页原样交回去, 顺序不变', async () => {
    const pages = [
      { jpeg: Buffer.from('page-1'), width: 12, height: 8 },
      { jpeg: Buffer.from('page-2'), width: 10, height: 14 },
    ]
    const out = await transcodeImageToJpeg(Buffer.from([1]), 'scan.tif', {
      decodeTiff: async () => pages,
    })
    expect(out.map((page) => [page.jpeg.toString(), page.width, page.height])).toEqual([
      ['page-1', 12, 8],
      ['page-2', 10, 14],
    ])
  })

  it('解不开: 报错带文件名 (只取最后一段, 不带目录)', async () => {
    await expect(
      transcodeImageToJpeg(Buffer.from([1]), 'C:\\照片\\IMG_5878.HEIC', {
        decodeHeic: async () => {
          throw new Error('这张 HEIC 解不开（文件可能已损坏）')
        },
      }),
    ).rejects.toThrow('IMG_5878.HEIC：这张 HEIC 解不开（文件可能已损坏）')
    await expect(
      transcodeImageToJpeg(Buffer.from([1]), '/tmp/扫描件.tif', {
        decodeTiff: async () => {
          throw new Error('这张 TIFF 有 3 页，超过了一次最多转 2 页的上限')
        },
      }),
    ).rejects.toThrow('扫描件.tif：这张 TIFF 有 3 页，超过了一次最多转 2 页的上限')
  })

  it('扩展名靠不住时: 由 format 指定走哪条解码, 报错仍带原来的文件名', async () => {
    const { deps, calls } = recorder()
    await transcodeImageToJpeg(Buffer.from([1]), '扫描件.txt', { ...deps, format: 'tiff' })
    await transcodeImageToJpeg(Buffer.from([2]), '照片.bin', { ...deps, format: 'heic' })
    expect(calls).toEqual(['tiff:1', 'heic:2'])
    await expect(
      transcodeImageToJpeg(Buffer.from([1]), '照片.bin', {
        decodeHeic: async () => {
          throw new Error('这张 HEIC 解不开')
        },
        format: 'heic',
      }),
    ).rejects.toThrow('照片.bin：这张 HEIC 解不开')
  })

  it('报错时的名字可以单独给: 按哪个文件选解码器、跟教师说哪个名字, 不一定是同一个', async () => {
    await expect(
      transcodeImageToJpeg(Buffer.from([1]), 'C:\\临时\\p12-abc123.heic', {
        decodeHeic: async () => {
          throw new Error('这张 HEIC 解不开')
        },
        label: '坏照片',
      }),
    ).rejects.toThrow('坏照片：这张 HEIC 解不开')
  })

  it('不用转的扩展名: 不接, 也不去碰解码器', async () => {
    const { deps, calls } = recorder()
    await expect(transcodeImageToJpeg(Buffer.from([1]), 'notes.gif', deps)).rejects.toThrow(
      '不支持的文件类型 .gif（能转的是 HEIC / HEIF / TIFF）',
    )
    expect(calls).toEqual([])
  })

  it('同时来几张: 一次只转一张, 后来的排着队', async () => {
    const events: string[] = []
    let releaseFirst = (): void => {}
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const decodeTiff: TranscodeDeps['decodeTiff'] = async (data) => {
      const tag = String(data[0])
      events.push(`start ${tag}`)
      if (tag === '1') await firstBlocked
      events.push(`end ${tag}`)
      return []
    }
    const first = transcodeImageToJpeg(Buffer.from([1]), 'a.tif', { decodeTiff })
    const second = transcodeImageToJpeg(Buffer.from([2]), 'b.tif', { decodeTiff })
    // 排在队尾的要等一个微任务才起跑; 让出一整轮再看
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(events).toEqual(['start 1'])
    releaseFirst()
    await Promise.all([first, second])
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2'])
  })

  it('前面一张转失败, 不挡住后面排着的', async () => {
    const decodeHeic: TranscodeDeps['decodeHeic'] = async (data) => {
      if (data[0] === 1) throw new Error('这张 HEIC 解不开')
      return [{ jpeg: Buffer.from('ok'), width: 1, height: 1 }]
    }
    const first = transcodeImageToJpeg(Buffer.from([1]), 'a.heic', { decodeHeic })
    const second = transcodeImageToJpeg(Buffer.from([2]), 'b.heic', { decodeHeic })
    await expect(first).rejects.toThrow('a.heic：这张 HEIC 解不开')
    expect((await second).map((page) => page.jpeg.toString())).toEqual(['ok'])
  })

  it('真的转: 多页 TIFF 走默认的 sharp, 逐页出图', async () => {
    const out = await transcodeImageToJpeg(fixture('tiff', 'scan-bitonal-g4.tif'), '扫描件.tif')
    expect(out.map((page) => [page.width, page.height])).toEqual([
      [120, 160],
      [120, 160],
      [120, 160],
    ])
    expect((await sharp(out[0].jpeg).metadata()).format).toBe('jpeg')
  })

  it('空的 TIFF: 报错带文件名与「解不开」', async () => {
    await expect(transcodeImageToJpeg(Buffer.alloc(0), '空.tif')).rejects.toThrow(
      '空.tif：这张 TIFF 是空文件，解不开',
    )
  })
})

describe('transcodeImageToJpeg — HEIC 这一条默认走工作线程', () => {
  // 默认的线程入口是正式构建的 dist/main/heic-worker.cjs, 单测里没有那份产物:
  // 这里只把「跑在哪」换成现打的, 其余 (读 wasm、超时、收线程) 都是真的。
  it('真的从线程里转出一张 JPEG', async () => {
    const workerPath = await buildHeicWorker()
    const out = await transcodeImageToJpeg(fixture('heic', 'quadrant.heic'), 'IMG_5878.HEIC', {
      decodeHeic: (data) => decodeHeic(data, { workerPath }).then((page) => [page]),
    })
    expect(out).toHaveLength(1)
    expect([out[0].width, out[0].height]).toEqual([64, 96])
    expect((await sharp(out[0].jpeg).metadata()).format).toBe('jpeg')
  })
})

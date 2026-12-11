// =============================================================
// 图片转码入口 — 不指定解码器时, HEIC 这一条默认走工作线程 (正式运行时走的就是这一条)
// 缺陷形态: 默认的那份解码器在单测里从来没人调过——别的用例要么自己传解码器, 要么经替身换了线程入口,
// 把它改成「不出图」也没有一条用例会红 (变异检查照出来的)。
// 契约: 默认调工作线程那边的 decodeHeic, 把解出的那一张包成数组交回去; 解不开的报错照样带文件名。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const decodeHeic = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/services/grading/transcode/heic-decoder', () => ({ decodeHeic }))

import { transcodeImageToJpeg } from '../../src/main/services/grading/image-transcode'

describe('transcodeImageToJpeg — 默认的 HEIC 解码器', () => {
  it('不指定解码器: 调 decodeHeic, 把解出的那一张交回去', async () => {
    const page = {
      jpeg: Buffer.from('jpeg-bytes'),
      width: 64,
      height: 96,
      orientationApplied: 6,
      threadId: 3,
    }
    decodeHeic.mockResolvedValueOnce(page)
    const data = Buffer.from([1, 2, 3])
    const out = await transcodeImageToJpeg(data, 'IMG_5878.HEIC')
    expect(decodeHeic).toHaveBeenCalledTimes(1)
    expect(decodeHeic.mock.calls[0]?.[0]).toBe(data)
    expect(out).toHaveLength(1)
    expect(out[0]?.jpeg).toBe(page.jpeg)
    expect([out[0]?.width, out[0]?.height]).toEqual([64, 96])
  })

  it('默认的解码器解不开: 报错带文件名', async () => {
    decodeHeic.mockRejectedValueOnce(new Error('这张 HEIC 解不开'))
    await expect(transcodeImageToJpeg(Buffer.from([1]), 'IMG_5878.HEIC')).rejects.toThrow(
      'IMG_5878.HEIC：这张 HEIC 解不开',
    )
  })
})

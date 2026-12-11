// =============================================================
// 对话里发 iPhone 原图 (HEIC) / 扫描件 (TIFF) — 与照片同一条路 (ADR 0026 第 6 条)
// 缺陷形态: 回形针的清单里没有这两种; 不在「只取大小」的名单里 → 整张图按文本读进内存、报「读取失败」;
// 拼给模型的说明里也不把它当卷面扫描件, 模型不知道能用 read_image 看。
// 契约: 选文件的框里有 heic / heif / tif / tiff; 只取大小不读内容; MIME 标成图片;
// 拼进消息时当试卷 / 作业扫描件处理 (不当文本解析), 并提示模型可以用 read_image 看。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const readFile = vi.fn()

vi.mock('../../../../src/renderer/lib/dialog', () => ({
  pickFileRefs: vi.fn(),
  uploadBrowserFiles: vi.fn(),
}))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ sys: { readFile } }),
  errText: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}))

import { pickFileRefs, uploadBrowserFiles } from '../../../../src/renderer/lib/dialog'
import { buildFinalText } from '../../../../src/renderer/pages/Chat/lib/chat-message'
import { useFileUpload } from '../../../../src/renderer/pages/Chat/hooks/useFileUpload'
import type { UploadedFile } from '../../../../src/renderer/pages/Chat/lib/chat-message'

const pickFileRefsMock = vi.mocked(pickFileRefs)
const uploadBrowserFilesMock = vi.mocked(uploadBrowserFiles)
const META_ONLY = { metaOnly: true }

beforeEach(() => {
  vi.clearAllMocks()
  pickFileRefsMock.mockResolvedValue([])
  uploadBrowserFilesMock.mockResolvedValue([])
  readFile.mockReset()
})

describe('useFileUpload — HEIC / TIFF', () => {
  it.each([
    ['IMG_5878.HEIC', 'image/heic'],
    ['IMG_5878.heif', 'image/heic'],
    ['扫描件.tif', 'image/tiff'],
    ['扫描件.TIFF', 'image/tiff'],
  ])('%s: 只取大小不读内容, 标成 %s', async (name, mimeType) => {
    const fileId = `f_${'H'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name, fileId }])
    readFile.mockResolvedValue({ success: true, path: fileId, name, size: 2_100_000 })
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledWith(fileId, META_ONLY)
    expect(result.current.uploadedFiles).toEqual([
      { name, path: fileId, size: 2_100_000, content: '', mimeType },
    ])
  })

  it('拖进来的 HEIC 也走同一条路 (经上传通道, 不读内容)', async () => {
    const fileId = `f_${'D'.repeat(32)}`
    uploadBrowserFilesMock.mockResolvedValue([{ name: '卷子.heic', fileId }])
    readFile.mockResolvedValue({ success: true, size: 900_000 })
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.addDroppedFiles([{ name: '卷子.heic', file: new File(['x'], '卷子.heic') }])
    })
    expect(uploadBrowserFilesMock).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledWith(fileId, META_ONLY)
    expect(result.current.uploadedFiles[0]?.mimeType).toBe('image/heic')
  })

  it('回形针的选择文件框里有 heic / heif / tif / tiff', async () => {
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    const filters = pickFileRefsMock.mock.calls[0]?.[0].filters ?? []
    const extensions = filters.flatMap((filter) => filter.extensions)
    for (const ext of ['heic', 'heif', 'tif', 'tiff', 'jpg', 'png', 'pdf']) {
      expect(extensions, ext).toContain(ext)
    }
  })
})

describe('buildFinalText — HEIC / TIFF 当卷面扫描件', () => {
  const upload = (name: string, mimeType: string): UploadedFile => ({
    name,
    path: `C:/照片/${name}`,
    size: 2_100_000,
    content: '',
    mimeType,
  })

  it.each([
    ['IMG_5878.HEIC', 'image/heic'],
    ['扫描件.tiff', 'image/tiff'],
    // MIME 没标对 (当成二进制) 时也按扩展名认出来
    ['扫描件.TIFF', 'application/octet-stream'],
  ])('%s: 不当文本解析, 提示模型用 read_image 看', (name, mimeType) => {
    const text = buildFinalText('帮我改了', [upload(name, mimeType)])
    expect(text).not.toContain('<untrusted_file_content>')
    expect(text).toContain('--- 文件: ' + name)
    expect(text).toContain('read_image')
    expect(text).toContain('eaa_grading_from_files')
  })
})

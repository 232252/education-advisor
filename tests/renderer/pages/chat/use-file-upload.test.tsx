// =============================================================
// useFileUpload — 对话页回形针选出来的文件
//
// 契约:
//   - 选文件走 pickFileRefs: 桌面(不走桥)给 { name, path }, 走 Web 桥(手机、局域网浏览器、
//     同样走桥的桌面主窗口)给 { name, fileId }。类型按**原文件名**判断, 交给主进程的定位符原样留着;
//   - 照片 / PDF / zip / Excel 只取大小(metaOnly), 不把二进制读成文本灌进内存——
//     真照片超过 10MB 时按文本读会直接报「读取失败」;
//   - 文本 / 代码文件读内容;
//   - 提示里写的是原文件名, 不是那串 fileId。
// beta.24–beta.28 的回归: 桌面主窗口走桥之后这里还拿返回值当路径, 按 fileId 判断类型
// (没有扩展名 → 一律走文本分支), 提示里显示「正在读取: f_…」。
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
import { useFileUpload } from '../../../../src/renderer/pages/Chat/hooks/useFileUpload'
import { toast } from '../../../../src/renderer/stores/toastStore'

const pickFileRefsMock = vi.mocked(pickFileRefs)
const uploadBrowserFilesMock = vi.mocked(uploadBrowserFiles)
const META_ONLY = { metaOnly: true }

beforeEach(() => {
  vi.clearAllMocks()
  pickFileRefsMock.mockResolvedValue([])
  uploadBrowserFilesMock.mockResolvedValue([])
  readFile.mockReset()
})

const lastFiles = (result: { current: ReturnType<typeof useFileUpload> }) =>
  result.current.uploadedFiles

describe('useFileUpload — 走 Web 桥(手机、局域网浏览器、桌面主窗口)', () => {
  it('照片: 按原文件名认出来, 只取大小不读内容, 交给主进程的是 fileId', async () => {
    const fileId = `f_${'A'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name: '作业1.jpg', fileId }])
    readFile.mockResolvedValue({
      success: true,
      path: fileId,
      name: '作业1.jpg',
      size: 3_500_000,
      mimeType: 'image/jpeg',
    })
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledWith(fileId, META_ONLY)
    expect(lastFiles(result)).toEqual([
      { name: '作业1.jpg', path: fileId, size: 3_500_000, content: '', mimeType: 'image/jpeg' },
    ])
  })

  it('提示里写原文件名, 不写那串 fileId', async () => {
    const fileId = `f_${'B'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name: '期中答卷.pdf', fileId }])
    readFile.mockResolvedValue({ success: true, path: fileId, name: '期中答卷.pdf', size: 900, mimeType: 'application/pdf' })
    const info = vi.spyOn(toast, 'info').mockImplementation(() => 0 as never)
    const success = vi.spyOn(toast, 'success').mockImplementation(() => 0 as never)
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    const said = [...info.mock.calls, ...success.mock.calls].map((c) => String(c[0])).join(' | ')
    expect(said).toContain('期中答卷.pdf')
    expect(said).not.toContain(fileId)
  })

  it('PDF / zip / Excel 同样只取大小', async () => {
    const names = ['答卷.pdf', '作业.zip', '花名册.xlsx', '名单.xls', '扫描件.PNG']
    pickFileRefsMock.mockResolvedValue(names.map((name, i) => ({ name, fileId: `f_${String(i).repeat(32)}` })))
    readFile.mockImplementation(async (_locator: string, opts?: { metaOnly?: boolean }) => ({
      success: true,
      size: 10,
      ...(opts?.metaOnly ? {} : { content: 'SHOULD-NOT-BE-READ' }),
    }))
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(readFile).toHaveBeenCalledTimes(names.length)
    for (const call of readFile.mock.calls) expect(call[1]).toEqual(META_ONLY)
    expect(lastFiles(result).map((f) => [f.name, f.content, f.mimeType])).toEqual([
      ['答卷.pdf', '', 'application/pdf'],
      ['作业.zip', '', 'application/zip'],
      ['花名册.xlsx', '', 'application/octet-stream'],
      ['名单.xls', '', 'application/octet-stream'],
      ['扫描件.PNG', '', 'image/png'],
    ])
  })

  it('文本文件: 读内容, 名字以主进程认出的为准, 定位符原样留着', async () => {
    const fileId = `f_${'C'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name: '笔记.txt', fileId }])
    readFile.mockResolvedValue({
      success: true,
      path: fileId,
      // 主进程按上传时的原名认出来的名字(可能与选的时候不同)
      name: '笔记（最终）.txt',
      size: 6,
      content: '你好',
      mimeType: 'text/plain',
    })
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(readFile).toHaveBeenCalledWith(fileId)
    expect(lastFiles(result)).toEqual([
      { name: '笔记（最终）.txt', path: fileId, size: 6, content: '你好', mimeType: 'text/plain' },
    ])
  })

  it('取大小失败: 附件照样留列表里(大小按 0), 不整份报「读取失败」', async () => {
    const fileId = `f_${'D'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name: '作业1.jpg', fileId }])
    readFile.mockRejectedValue(new Error('meta 读不出来'))
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 0 as never)
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(lastFiles(result)).toEqual([
      { name: '作业1.jpg', path: fileId, size: 0, content: '', mimeType: 'image/jpeg' },
    ])
    expect(error).not.toHaveBeenCalled()
  })
})

describe('useFileUpload — 桌面(不走桥)', () => {
  it('选出来的是路径: 照片只取大小, 附件里留的是路径', async () => {
    pickFileRefsMock.mockResolvedValue([{ name: '作业1.jpg', path: 'C:/照片/作业1.jpg' }])
    readFile.mockResolvedValue({ success: true, path: 'C:/照片/作业1.jpg', name: '作业1.jpg', size: 2048, mimeType: 'image/jpeg' })
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(readFile).toHaveBeenCalledWith('C:/照片/作业1.jpg', META_ONLY)
    expect(lastFiles(result)).toEqual([
      { name: '作业1.jpg', path: 'C:/照片/作业1.jpg', size: 2048, content: '', mimeType: 'image/jpeg' },
    ])
  })
})

describe('useFileUpload — 选择与移除', () => {
  it('选了又取消: 什么都不读、什么都不提示', async () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => 0 as never)
    pickFileRefsMock.mockResolvedValue([])
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(readFile).not.toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
    expect(lastFiles(result)).toEqual([])
  })

  it('移除: 按下标拿掉一个', async () => {
    pickFileRefsMock.mockResolvedValue([
      { name: 'a.txt', fileId: `f_${'1'.repeat(32)}` },
      { name: 'b.txt', fileId: `f_${'2'.repeat(32)}` },
    ])
    readFile.mockImplementation(async (_locator: string, _opts?: unknown) => ({ success: true, content: 'x', size: 1, mimeType: 'text/plain' }))
    const info = vi.spyOn(toast, 'info').mockImplementation(() => 0 as never)
    const success = vi.spyOn(toast, 'success').mockImplementation(() => 0 as never)
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    expect(lastFiles(result).map((f) => f.name)).toEqual(['a.txt', 'b.txt'])
    act(() => result.current.removeFile(0))
    expect(lastFiles(result).map((f) => f.name)).toEqual(['b.txt'])
    // 多选: 一条进度、一条汇总, 不是每个文件各来一条
    expect(info).toHaveBeenCalledTimes(1)
    expect(success).toHaveBeenCalledTimes(1)
  })
})

describe('useFileUpload — 拖进来 / 粘贴进来的文件(ADR 0023)', () => {
  const pending = (body: string, realName: string, type: string, displayName: string) => ({
    file: new File([body], realName, { type }),
    name: displayName,
  })
  const quietToasts = () => ({
    info: vi.spyOn(toast, 'info').mockImplementation(() => 0 as never),
    success: vi.spyOn(toast, 'success').mockImplementation(() => 0 as never),
    error: vi.spyOn(toast, 'error').mockImplementation(() => 0 as never),
  })

  it('拖进来的照片: 走上传通道拿到 fileId, 之后与回形针选的完全一样(只取大小、不读内容)', async () => {
    const fileId = `f_${'E'.repeat(32)}`
    uploadBrowserFilesMock.mockResolvedValue([{ name: '作业2.jpg', fileId }])
    readFile.mockResolvedValue({
      success: true,
      path: fileId,
      name: '作业2.jpg',
      size: 2_048_000,
      mimeType: 'image/jpeg',
    })
    const toasts = quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.addDroppedFiles([pending('bytes', '作业2.jpg', 'image/jpeg', '作业2.jpg')])
    })
    expect(uploadBrowserFilesMock).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledWith(fileId, META_ONLY)
    expect(lastFiles(result)).toEqual([
      { name: '作业2.jpg', path: fileId, size: 2_048_000, content: '', mimeType: 'image/jpeg' },
    ])
    const said = [...toasts.info.mock.calls, ...toasts.success.mock.calls].map((c) => String(c[0])).join(' | ')
    expect(said).toContain('作业2.jpg')
    expect(said).not.toContain(fileId)
  })

  it('粘贴的图片: 列表里是起好的显示名, 交给主进程的是上传得到的 fileId', async () => {
    const fileId = `f_${'F'.repeat(32)}`
    uploadBrowserFilesMock.mockResolvedValue([{ name: '粘贴图片-1.png', fileId }])
    readFile.mockResolvedValue({ success: true, path: fileId, size: 900, mimeType: 'image/png' })
    quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.addDroppedFiles([pending('bytes', 'image.png', 'image/png', '粘贴图片-1.png')])
    })
    expect(lastFiles(result)).toEqual([
      { name: '粘贴图片-1.png', path: fileId, size: 900, content: '', mimeType: 'image/png' },
    ])
  })

  it('拖进来的文本文件: 读内容', async () => {
    const fileId = `f_${'9'.repeat(32)}`
    uploadBrowserFilesMock.mockResolvedValue([{ name: '笔记.txt', fileId }])
    readFile.mockResolvedValue({ success: true, path: fileId, name: '笔记.txt', size: 6, content: '你好', mimeType: 'text/plain' })
    quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.addDroppedFiles([pending('你好', '笔记.txt', 'text/plain', '笔记.txt')])
    })
    expect(readFile).toHaveBeenCalledWith(fileId)
    expect(lastFiles(result)).toEqual([{ name: '笔记.txt', path: fileId, size: 6, content: '你好', mimeType: 'text/plain' }])
  })

  it('什么都没有: 不上传、不读、不提示', async () => {
    const toasts = quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.addDroppedFiles([])
    })
    expect(uploadBrowserFilesMock).not.toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalled()
    expect(toasts.info).not.toHaveBeenCalled()
    expect(lastFiles(result)).toEqual([])
  })

  it('上传失败: 一条失败提示说清原因, 已有的附件不受影响', async () => {
    const pickedId = `f_${'A'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name: '答卷.pdf', fileId: pickedId }])
    readFile.mockResolvedValue({ success: true, path: pickedId, size: 10, mimeType: 'application/pdf' })
    const toasts = quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    uploadBrowserFilesMock.mockRejectedValue(new Error('文件太大：网页版单个文件最大 200 MB'))
    await act(async () => {
      await result.current.addDroppedFiles([pending('bytes', '作业2.jpg', 'image/jpeg', '作业2.jpg')])
    })
    expect(toasts.error).toHaveBeenCalledTimes(1)
    expect(String(toasts.error.mock.calls[0]?.[0])).toContain('200 MB')
    expect(lastFiles(result).map((f) => f.name)).toEqual(['答卷.pdf'])
  })

  it('拖进来的文件夹: 提示怎么处理, 不去上传文件夹', async () => {
    const toasts = quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleDrop({
        uploads: [pending('bytes', '作业2.jpg', 'image/jpeg', '作业2.jpg')],
        skippedFolders: ['九班作业'],
      })
    })
    expect(uploadBrowserFilesMock).toHaveBeenCalledTimes(1)
    const said = toasts.info.mock.calls.map((c) => String(c[0])).join(' | ')
    expect(said).toContain('九班作业')
    expect(said).toContain('zip')
  })

  it('拖进来的文件与回形针选的可以并存', async () => {
    const pickedId = `f_${'1'.repeat(32)}`
    const droppedId = `f_${'2'.repeat(32)}`
    pickFileRefsMock.mockResolvedValue([{ name: '答卷.pdf', fileId: pickedId }])
    uploadBrowserFilesMock.mockResolvedValue([{ name: '作业2.jpg', fileId: droppedId }])
    readFile.mockImplementation(async (_locator: string, _opts?: unknown) => ({ success: true, size: 5 }))
    quietToasts()
    const { result } = renderHook(() => useFileUpload())
    await act(async () => {
      await result.current.handleUpload()
    })
    await act(async () => {
      await result.current.addDroppedFiles([pending('bytes', '作业2.jpg', 'image/jpeg', '作业2.jpg')])
    })
    expect(lastFiles(result).map((f) => [f.name, f.path])).toEqual([
      ['答卷.pdf', pickedId],
      ['作业2.jpg', droppedId],
    ])
  })
})

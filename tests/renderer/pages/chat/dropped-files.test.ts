// =============================================================
// 对话页拖进来 / 粘贴进来的文件(ADR 0023 决策 9)
//
// 契约: 拖拽与粘贴只负责把 DataTransfer 整理成「待上传的文件 + 显示名」;
//       文件夹拖不进来(跳过并报名字);粘贴的图片都叫 image.png, 给它们起能分得开的显示名。
//       上传走与回形针相同的通道, 之后与选出来的文件完全一样(见 use-file-upload 测试)。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  pendingFromClipboard,
  pendingFromDataTransfer,
} from '../../../../src/renderer/pages/Chat/lib/dropped-files'

type Entry = { isDirectory?: boolean; name?: string }

/** 模拟浏览器的 DataTransfer: files 是文件清单, items 上挂着条目(文件夹只能从这里看出来) */
function dataTransfer(files: File[], entries: Array<Entry | null> = []) {
  const items = entries.map((entry, index) => ({
    kind: 'file',
    webkitGetAsEntry: () => entry,
    webkitGetAsFile: () => files[index] ?? null,
  }))
  return { files, items, types: files.length > 0 ? ['Files'] : [] } as unknown as DataTransfer
}

const photo = (name: string) => new File(['bytes'], name, { type: 'image/jpeg' })

describe('pendingFromDataTransfer — 拖进来的', () => {
  it('文件原样收下, 显示名就是原文件名', () => {
    const a = photo('作业1.jpg')
    const b = new File(['x'], '笔记.txt', { type: 'text/plain' })
    const out = pendingFromDataTransfer(dataTransfer([a, b]))
    expect(out.skippedFolders).toEqual([])
    expect(out.uploads.map((item) => ({ name: item.name, file: item.file }))).toEqual([
      { name: '作业1.jpg', file: a },
      { name: '笔记.txt', file: b },
    ])
  })

  it('文件夹跳过并报上名字, 同名的文件不受影响', () => {
    const inside = photo('作业1.jpg')
    const out = pendingFromDataTransfer(
      dataTransfer([inside], [{ isDirectory: true, name: '九班作业' }, null]),
    )
    expect(out.skippedFolders).toEqual(['九班作业'])
    expect(out.uploads.map((item) => item.name)).toEqual(['作业1.jpg'])
  })

  it('浏览器把文件夹也列在文件清单里(没有内容的空壳): 这一条不收, 旁边的文件照收', () => {
    const shell = photo('九班作业')
    const real = photo('作业1.jpg')
    const out = pendingFromDataTransfer(
      dataTransfer([shell, real], [null, { isDirectory: true, name: '九班作业' }]),
    )
    expect(out.skippedFolders).toEqual(['九班作业'])
    expect(out.uploads.map((item) => item.name)).toEqual(['作业1.jpg'])
  })

  it('只拖了一个文件夹: 没有可上传的文件', () => {
    const out = pendingFromDataTransfer(dataTransfer([], [{ isDirectory: true, name: '九班作业' }]))
    expect(out).toEqual({ uploads: [], skippedFolders: ['九班作业'] })
  })

  it('浏览器不给条目(只有文件清单)时照常收下', () => {
    const a = photo('答卷.png')
    const bare = { files: [a], items: [] } as unknown as DataTransfer
    expect(pendingFromDataTransfer(bare)).toEqual({ uploads: [{ file: a, name: '答卷.png' }], skippedFolders: [] })
  })

  it('什么都没拖: 两边都是空的', () => {
    expect(pendingFromDataTransfer(dataTransfer([]))).toEqual({ uploads: [], skippedFolders: [] })
  })

  it('一次拖很多: 最多收 50 个, 多的丢掉', () => {
    const many = Array.from({ length: 60 }, (_, i) => photo(`卷${i}.jpg`))
    expect(pendingFromDataTransfer(dataTransfer(many)).uploads).toHaveLength(50)
  })
})

describe('pendingFromClipboard — 粘贴进来的', () => {
  it('剪贴板里只有文字: 没有文件', () => {
    const cd = { files: [], items: [], types: ['text/plain'] } as unknown as DataTransfer
    expect(pendingFromClipboard(cd)).toEqual([])
    expect(pendingFromClipboard(null)).toEqual([])
  })

  it('粘贴的图片都叫 image.png: 按顺序起名「粘贴图片-N」, 扩展名跟着实际类型', () => {
    const png = new File(['a'], 'image.png', { type: 'image/png' })
    const jpg = new File(['b'], 'image.png', { type: 'image/jpeg' })
    const out = pendingFromClipboard(dataTransfer([png, jpg]))
    expect(out.map((item) => item.name)).toEqual(['粘贴图片-1.png', '粘贴图片-2.jpeg'])
    expect(out[0]?.file).toBe(png)
  })

  it('本来就有名字的文件不改名', () => {
    const doc = new File(['a'], '周记.docx', { type: 'application/octet-stream' })
    expect(pendingFromClipboard(dataTransfer([doc])).map((item) => item.name)).toEqual(['周记.docx'])
  })

  it('同名但有意义的文件: 不因为重名就改名', () => {
    const a = photo('作业.jpg')
    expect(pendingFromClipboard(dataTransfer([a]))[0]?.name).toBe('作业.jpg')
  })
})

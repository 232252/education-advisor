// =============================================================
// groupPaperImportFiles — 「导入试卷」的归组按原文件名, 不看路径
// 背景(#69 起桌面主窗口也走 Web 桥): 网页版上选出来的文件没有路径, 只有上传得到的
// 不透明 fileId; 原文件名随文件引用一起带回来。同名多页归成一份的规则不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import { groupPaperImportFiles, groupPaperImportPaths } from '../../src/shared/grading-helpers'

describe('groupPaperImportFiles', () => {
  it('网页版上传的文件(只有 fileId): 同名多页按原文件名归成一份, fileId 与文件名原样保留', () => {
    const files = [
      { name: '张三_1.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: 'IMG_001.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
      { name: '张三_2.jpg', fileId: 'f_cccccccccccccccccccc' },
      { name: 'IMG_002.jpg', fileId: 'f_dddddddddddddddddddd' },
    ]
    expect(groupPaperImportFiles(files)).toEqual([
      { files: [files[0], files[2]] },
      { files: [files[1]] },
      { files: [files[3]] },
    ])
  })

  it('桌面(带路径): 同一套规则, 引用原样交回', () => {
    const files = [
      { name: '张三 第1页.jpg', path: 'C:/扫描/张三 第1页.jpg' },
      { name: '李四.jpg', path: 'C:/扫描/李四.jpg' },
      { name: '张三 第2页.jpg', path: 'C:/扫描/张三 第2页.jpg' },
    ]
    expect(groupPaperImportFiles(files)).toEqual([
      { files: [files[0], files[2]] },
      { files: [files[1]] },
    ])
  })

  it('空清单给空数组; 组间与组内保持原选择顺序', () => {
    expect(groupPaperImportFiles([])).toEqual([])
    const files = [
      { name: '李四.jpg', fileId: 'f_b' },
      { name: '张三_2.jpg', fileId: 'f_a2' },
      { name: '张三_1.jpg', fileId: 'f_a1' },
    ]
    expect(groupPaperImportFiles(files)).toEqual([
      { files: [files[0]] },
      { files: [files[1], files[2]] },
    ])
  })

  it('相机流水号不归组(IMG_001 / IMG_002 是两份卷): 只有 fileId 时同样如此', () => {
    const files = [
      { name: 'IMG_001.jpg', fileId: 'f_1' },
      { name: 'IMG_002.jpg', fileId: 'f_2' },
    ]
    expect(groupPaperImportFiles(files)).toEqual([{ files: [files[0]] }, { files: [files[1]] }])
  })

  it('groupPaperImportPaths(压缩包展开那条路)照旧按路径的文件名归组, 回执仍是 { path }', () => {
    expect(
      groupPaperImportPaths(['C:/z/张三_1.jpg', 'C:/z/李四.jpg', 'C:/z/张三_2.jpg', '', 3 as unknown as string]),
    ).toEqual([
      { files: [{ path: 'C:/z/张三_1.jpg' }, { path: 'C:/z/张三_2.jpg' }] },
      { files: [{ path: 'C:/z/李四.jpg' }] },
    ])
  })
})

// =============================================================
// batch 151 — 批改存储布局与落盘名安全(storage-layout,从 service 抽出)
//
// 缺陷面:
//   1. 落盘名安全判定原先是 paperFilePath 内联的三条 includes,与导入侧
//      safeStoredName 清洗、批量导入校验各写一套 —— 加一条规则要改三处。
//   2. 预览 MIME 原按扩展名拼 `image/${ext}`:未知扩展名会拼出
//      `image/heic` / `image/jpg` 这类非法 MIME 直接糊给渲染端,
//      现在统一走 task-guards.mimeFromExt(未知回落 image/jpeg)。
//   3. 路径拼接散在 service 私有方法里,「文件放哪」无法单测。
// =============================================================

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createGradingStoragePaths,
  isSafeStoredName,
  paperFilePath,
  paperMimeFromName,
  taskFilesDir,
  taskJsonPath,
  taskTemplateDir,
} from '../../src/main/services/grading/storage-layout'

const paths = createGradingStoragePaths(join('C:', 'appData', 'grading'))

describe('createGradingStoragePaths — 目录布局', () => {
  it('baseDir 下派生 tasks/ 与 files/', () => {
    expect(paths.baseDir).toBe(join('C:', 'appData', 'grading'))
    expect(paths.tasksDir).toBe(join('C:', 'appData', 'grading', 'tasks'))
    expect(paths.filesDir).toBe(join('C:', 'appData', 'grading', 'files'))
  })

  it('任务 JSON / 扫描件目录 / 母版目录 / 单份文件路径拼接正确', () => {
    const id = 'grading-1700000000000-abcd'
    expect(taskJsonPath(paths, id)).toBe(join(paths.tasksDir, `${id}.json`))
    expect(taskFilesDir(paths, id)).toBe(join(paths.filesDir, id))
    expect(taskTemplateDir(paths, id)).toBe(join(paths.filesDir, id, 'template'))
    expect(paperFilePath(paths, id, '张三-1.jpg')).toBe(join(paths.filesDir, id, '张三-1.jpg'))
  })
})

describe('isSafeStoredName — 落盘名最后一道闸', () => {
  it('普通名与中文名放行', () => {
    expect(isSafeStoredName('paper-1-张三.jpg')).toBe(true)
    expect(isSafeStoredName('a.png')).toBe(true)
  })

  it('路径分隔符/穿越序列/控制字符/空名/超长名拒绝', () => {
    for (const bad of [
      '',
      '   ',
      'a/b.jpg',
      'a\\b.jpg',
      '../etc/passwd',
      'x..y.jpg',
      'a\0b.jpg',
      'a\nb.jpg',
      `${'a'.repeat(201)}.jpg`,
    ]) {
      expect(isSafeStoredName(bad)).toBe(false)
    }
  })

  it('非字符串输入拒绝(IPC 传入 null/数字不得被 String() 放行)', () => {
    expect(isSafeStoredName(null)).toBe(false)
    expect(isSafeStoredName(123)).toBe(false)
    expect(isSafeStoredName(undefined)).toBe(false)
    expect(isSafeStoredName({ name: 'a.jpg' })).toBe(false)
  })
})

describe('paperMimeFromName — 预览 MIME 统一映射', () => {
  it('图片扩展名映射正确', () => {
    expect(paperMimeFromName('a.png')).toBe('image/png')
    expect(paperMimeFromName('a.WEBP')).toBe('image/webp')
    expect(paperMimeFromName('a.bmp')).toBe('image/bmp')
    expect(paperMimeFromName('a.jpg')).toBe('image/jpeg')
    expect(paperMimeFromName('a.jpeg')).toBe('image/jpeg')
  })

  it('未知/缺失扩展名回落 image/jpeg(不再拼出非法 MIME)', () => {
    expect(paperMimeFromName('a.heic')).toBe('image/jpeg')
    expect(paperMimeFromName('noext')).toBe('image/jpeg')
  })
})

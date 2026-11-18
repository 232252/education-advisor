// batch 115 — paperGroupKey 把 .数字 当扩展名剥掉,不同扫描件误并组
// 点号流水扫描仪输出 IMG.001/IMG.002(无扩展名)被 stripExt 剥成同一 img
// → 两份不同试卷归为一组。修复: 纯数字后缀不剥(真实扩展名含字母)。

import { describe, expect, it } from 'vitest'
import { paperGroupKey } from '../../src/shared/grading-helpers'

describe('paperGroupKey — 点号流水号', () => {
  it('IMG.001 与 IMG.002 不得同组(缺陷形态: 都剥成 img)', () => {
    expect(paperGroupKey('IMG.001')).not.toBe(paperGroupKey('IMG.002'))
  })

  it('scan.1 与 scan.2 不得同组', () => {
    expect(paperGroupKey('scan.1')).not.toBe(paperGroupKey('scan.2'))
  })

  it('真实扩展名照常剥离(回归锚)', () => {
    expect(paperGroupKey('张三.jpg')).toBe(paperGroupKey('张三.png'))
    expect(paperGroupKey('数学第1页.jpg')).toBe('数学')
  })

  it('相机下划线流水仍各自独立(回归锚)', () => {
    expect(paperGroupKey('IMG_001.jpg')).not.toBe(paperGroupKey('IMG_002.jpg'))
  })

  it('中文名 trailing _1/_2 归组契约保留(回归锚)', () => {
    expect(paperGroupKey('张三_1.jpg')).toBe(paperGroupKey('张三_2.jpg'))
  })
})
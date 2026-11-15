// =============================================================
// batch 37 — class-id 入学年份不得被当年级/班号
// gradeToNumber 的 /^\d+\s*班/ 防呆只挡"3班";"2024级3班"取首个
// \d+=2024 当年级,classNoFromName 也取 2024 → inferClassFromLabel
// 产出 G2024-2024(入学年份被当年级+班号,常见花名册标题格式)。
// 契约: 含"级"的入学年份标签不应推断出年级数字(返回 null 交人工),
//       班号应取"班"前的数字而非年份。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  classNoFromName,
  computeAutoClassId,
  gradeToNumber,
  inferClassFromLabel,
} from '../../src/shared/class-id'

describe('class-id — 入学年份标签', () => {
  it('gradeToNumber("2024级3班") 不把 2024 当年级', () => {
    expect(gradeToNumber('2024级3班')).toBeNull()
  })

  it('classNoFromName("2024级3班") 取班号 3 而非年份 2024', () => {
    expect(classNoFromName('2024级3班')).toBe('3')
  })

  it('inferClassFromLabel("2024级3班") 不产出 G2024-2024', () => {
    const r = inferClassFromLabel('2024级3班')
    // 无法可靠推断年级时返回 null(交人工填写),不得产出错误编号
    if (r) {
      expect(r.class_id).not.toBe('G2024-2024')
      expect(r.class_id).not.toMatch(/^G2024-/)
    } else {
      expect(r).toBeNull()
    }
  })

  it('computeAutoClassId("", "2024级3班") 不产出 G2024-*', () => {
    const id = computeAutoClassId('', '2024级3班')
    if (id) expect(id).not.toMatch(/^G2024-/)
  })

  it('正常标签不受影响: 高一4班 → G10-4(回归锚)', () => {
    expect(inferClassFromLabel('高一4班')?.class_id).toBe('G10-4')
  })

  it('正常标签不受影响: 九年级3班 → G9-3(回归锚)', () => {
    expect(inferClassFromLabel('九年级3班')?.class_id).toBe('G9-3')
  })

  it('纯班号 3班 不推断年级(回归锚)', () => {
    expect(gradeToNumber('3班')).toBeNull()
    expect(classNoFromName('3班')).toBe('3')
  })
})
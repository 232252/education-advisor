// batch 135 — 同名班级索引静默覆盖致导入串班
// buildClassIndex 对 name 与 class_id 共用一个 Map,index.set(c.name,…)
// 后者覆盖前者。schema 仅 class_id UNIQUE,跨年级同名"1班"合法可建。
// 两同名班存在时按班级名导入,学生全部静默落到最后一个班。
// 契约: name 冲突时移除该键(回落 class_not_found),class_id 键不受影响。

import { describe, expect, it } from 'vitest'
import { buildClassIndex } from '../../src/main/ipc/students/excel-import'
import type { ClassEntity } from '../../src/shared/types/class'

function cls(id: string, classId: string, name: string): ClassEntity {
  return { id, class_id: classId, name, archived: false, created_at: 0 }
}

describe('buildClassIndex — 同名班级', () => {
  it('同名班 name 键不得静默指向后者(缺陷形态: 覆盖串班)', () => {
    const index = buildClassIndex([cls('1', 'G7-1', '1班'), cls('2', 'G8-1', '1班')])
    // 歧义 name 键须移除,导入回落 class_not_found 而非静默归到 G8-1
    expect(index.get('1班')).toBeUndefined()
  })

  it('class_id 键不受同名影响(回归锚)', () => {
    const index = buildClassIndex([cls('1', 'G7-1', '1班'), cls('2', 'G8-1', '1班')])
    expect(index.get('G7-1')).toBe('G7-1')
    expect(index.get('G8-1')).toBe('G8-1')
  })

  it('不重名班级照常(回归锚)', () => {
    const index = buildClassIndex([
      cls('1', 'G7-1', '七年级1班'),
      cls('2', 'G7-2', '七年级2班'),
    ])
    expect(index.get('七年级1班')).toBe('G7-1')
    expect(index.get('七年级2班')).toBe('G7-2')
  })

  it('三班同名同样移除歧义键', () => {
    const index = buildClassIndex([
      cls('1', 'G7-1', '1班'),
      cls('2', 'G8-1', '1班'),
      cls('3', 'G9-1', '1班'),
    ])
    expect(index.get('1班')).toBeUndefined()
    expect(index.get('G9-1')).toBe('G9-1')
  })
})
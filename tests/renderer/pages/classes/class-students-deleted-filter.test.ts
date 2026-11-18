// =============================================================
// batch 101 — Classes 页软删除学生未过滤(全仓唯一漏网)
// studentStore 存未过滤全量(含 Deleted),Students/Academics/
// Dashboard/Grading/CommandPalette 均滤 status!=='Deleted',
// 唯 Classes 的 filterClassStudents/filterAssignableStudents 不看:
// 已删学生仍现班级名单/可分入列表;useClassesData.counts 含 Deleted
// 致 useClassActions 删班守卫永久阻止(班裡实际已无在读学生)。
// 契约: 两过滤函数与 counts 排除 Deleted;正常学生不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  filterAssignableStudents,
  filterClassStudents,
} from '../../../../src/renderer/pages/Classes/lib/students'

const active = { name: '张三', class_id: 'G7-1', risk: '低', status: 'Active' } as never
const deleted = { name: '李四', class_id: 'G7-1', risk: '高', status: 'Deleted' } as never
const other = { name: '王五', class_id: 'G7-2', risk: '低', status: 'Active' } as never
const deletedOther = { name: '赵六', class_id: 'G7-2', risk: '低', status: 'Deleted' } as never

describe('filterClassStudents — 排除软删除', () => {
  it('本班已删学生不出现在名单(缺陷形态: 仅按 class_id 过滤)', () => {
    const out = filterClassStudents([active, deleted], 'G7-1')
    expect(out.map((s) => s.name)).toEqual(['张三'])
  })

  it('正常学生照常(回归锚)', () => {
    const out = filterClassStudents([active, other], 'G7-1')
    expect(out.map((s) => s.name)).toEqual(['张三'])
  })
})

describe('filterAssignableStudents — 排除软删除', () => {
  it('其他班已删学生不可被分入(缺陷形态: 已删学生进可分入列表)', () => {
    const out = filterAssignableStudents([active, other, deletedOther], 'G7-1')
    expect(out.map((s) => s.name)).toEqual(['王五'])
  })

  it('本班学生(含已删)不在可分入列表(回归锚)', () => {
    const out = filterAssignableStudents([active, deleted, other], 'G7-1')
    expect(out.map((s) => s.name)).toEqual(['王五'])
  })
})

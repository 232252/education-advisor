// =============================================================
// batch-from-files loadRoster — 班级过滤精确匹配
//
// 缺陷: cls 为空恒通过(无班级学生混入);cls.includes(wanted)
// 子串匹配致"二一班"混入"一班"。契约: 指定班级时精确匹配,
// 空班级学生不混入。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { execute: mocks.execute },
}))
vi.mock('../../src/main/services/teacher-confirm', () => ({
  requireTeacherConfirm: vi.fn(async () => {}),
}))
vi.mock('../../src/main/services/grading/dual-model-guard', () => ({
  assertDualModelConfigured: vi.fn(),
}))
vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  startGrading: vi.fn(async () => {}),
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: {},
}))
vi.mock('../../src/main/services/grading/identify-papers', () => ({
  identifyUnassignedPapers: vi.fn(async () => ({})),
}))
vi.mock('../../src/main/services/grading/roster-file', () => ({
  parseRosterFile: vi.fn(async () => []),
}))
vi.mock('../../src/main/services/grading/rubric-extract', () => ({
  extractRubricFromSamples: vi.fn(async () => []),
}))

import { loadRoster } from '../../src/main/services/grading/batch-from-files'

function students(list: Array<{ name: string; class_id?: string; class?: string }>) {
  mocks.execute.mockResolvedValue({ success: true, data: { students: list } })
}

describe('loadRoster — 班级过滤', () => {
  it('指定班级:精确匹配,子串班级不混入', async () => {
    students([
      { name: '张三', class_id: '一班' },
      { name: '李四', class_id: '二一班' },
      { name: '王五', class_id: '一年级一班' },
    ])
    const roster = await loadRoster('一班')
    expect(roster.map((s) => s.name)).toEqual(['张三'])
  })

  it('指定班级:无班级学生不混入', async () => {
    students([
      { name: '张三', class_id: '一班' },
      { name: '无班级生' },
      { name: '空串生', class_id: '' },
    ])
    const roster = await loadRoster('一班')
    expect(roster.map((s) => s.name)).toEqual(['张三'])
  })

  it('不指定班级:全部返回(不回归)', async () => {
    students([
      { name: '张三', class_id: '一班' },
      { name: '无班级生' },
    ])
    const roster = await loadRoster()
    expect(roster.map((s) => s.name)).toEqual(['张三', '无班级生'])
  })

  it('class 字段兜底(class_id 缺失时)', async () => {
    students([
      { name: '张三', class: '一班' },
      { name: '李四', class: '二班' },
    ])
    const roster = await loadRoster('一班')
    expect(roster.map((s) => s.name)).toEqual(['张三'])
  })
})
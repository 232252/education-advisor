// =============================================================
// batch 35 — 考试选择失效须重置
// 选中考试被删除/列表刷新后 id 不存在,原 effect 仅 prev||默认 补空,
// 不校验成员资格 → useConductEvents find 失败 events 恒 null,操行对比
// 列静默消失且选择器空白。契约: prev 不在 ids 中时重置为默认。
// =============================================================

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ExamDef } from '@shared/types'

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ eaa: { range: vi.fn(async () => ({ success: true, data: { events: [] } })) } }),
}))

import { useExamPairSelection } from '../../../src/renderer/hooks/useExamPair'

function exam(id: string, date: string): ExamDef {
  return { id, name: id, type: 'midterm', date, semester: 's', subjects: [], createdAt: '' } as ExamDef
}

describe('useExamPairSelection — 失效选择重置', () => {
  it('选中考试被删除后重置为默认(不残留失效 id)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    // 默认选最近两场 e2/e3
    expect(result.current.examAId).toBe('e2')
    expect(result.current.examBId).toBe('e3')
    // 删除 e2(当前 A),列表剩 e1/e3
    const next = [exam('e1', '2026-01-01'), exam('e3', '2026-03-01')]
    rerender({ exams: next })
    // A 失效 → 重置为默认倒数第二(e1),不残留 e2
    expect(result.current.examAId).toBe('e1')
    expect(result.current.examBId).toBe('e3')
  })
})
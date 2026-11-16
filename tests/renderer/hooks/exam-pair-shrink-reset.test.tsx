// =============================================================
// batch 81 — 考试列表缩到 <2 场时残留失效 id(UX/功能)
// useExamPairSelection effect `length<2` 早退:删考试剩 1 场时 examAId/
// examBId 残留已删 id,选择器空白值、操行对比静默消失(正是 batch35 声称
// 消除的形态)。契约: 0<length<2 时校验成员资格,失效置 '';length===0
// 保持(防瞬态重载清手动选择)。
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

describe('useExamPairSelection — 缩到不足两场', () => {
  it('删考试剩 1 场: 失效 id 重置为空(不残留已删 id)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    expect(result.current.examAId).toBe('e2')
    expect(result.current.examBId).toBe('e3')
    // 删到剩 1 场(e1),e2/e3 均已删
    rerender({ exams: [exam('e1', '2026-01-01')] })
    // 缺陷形态: length<2 早退,残留 e2/e3
    expect(result.current.examAId).toBe('')
    expect(result.current.examBId).toBe('')
  })

  it('剩 1 场且当前选中仍有效: 保留有效选择', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    // 手动选 e1 为 A
    result.current.setExamAId('e1')
    rerender({ exams: [exam('e1', '2026-01-01')] })
    // e1 仍在列表 → 保留;e2 已删 → 置空
    expect(result.current.examAId).toBe('e1')
    expect(result.current.examBId).toBe('')
  })

  it('列表瞬态清空(length===0): 不清手动选择(防重载抖动)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    result.current.setExamAId('e1')
    result.current.setExamBId('e2')
    rerender({ exams: [] })
    // 瞬态空列表不清选择(异步重载中间态)
    expect(result.current.examAId).toBe('e1')
    expect(result.current.examBId).toBe('e2')
  })

  it('≥2 场失效重置仍工作(回归锚)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    rerender({ exams: [exam('e1', '2026-01-01'), exam('e3', '2026-03-01')] })
    expect(result.current.examAId).toBe('e1')
    expect(result.current.examBId).toBe('e3')
  })
})
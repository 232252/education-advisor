// batch 115 — 删除末场考试后 A/B 选择碰撞为同一场
// 初始 [e1,e2,e3]→A=e2,B=e3;删 e3 剩 [e1,e2]:A=e2 有效保留,
// B=e3 失效回落 defB=e2 → A===B,操行对比自己比自己静默归零。

import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useExamPairSelection } from '../../../src/renderer/hooks/useExamPair'
import type { ExamDef } from '../../../src/shared/types'

function exam(id: string, date: string): ExamDef {
  return { id, name: id, date, subjects: [] } as unknown as ExamDef
}

describe('useExamPairSelection — 删末场碰撞', () => {
  it('删末场后 A≠B(缺陷形态: A===B=e2)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    expect(result.current.examAId).toBe('e2')
    expect(result.current.examBId).toBe('e3')
    rerender({ exams: [exam('e1', '2026-01-01'), exam('e2', '2026-02-01')] })
    expect(result.current.examAId).not.toBe(result.current.examBId)
    expect(result.current.examBId).toBe('e2')
    expect(result.current.examAId).toBe('e1')
  })

  it('删首场后 B 保留 A 回落不碰撞(对称回归锚)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    rerender({ exams: [exam('e2', '2026-02-01'), exam('e3', '2026-03-01')] })
    expect(result.current.examAId).not.toBe(result.current.examBId)
  })

  it('手动选择仍有效时不被覆盖(回归锚)', () => {
    const initial = [exam('e1', '2026-01-01'), exam('e2', '2026-02-01'), exam('e3', '2026-03-01')]
    const { result, rerender } = renderHook(({ exams }) => useExamPairSelection(exams), {
      initialProps: { exams: initial },
    })
    result.current.setExamAId('e1')
    rerender({ exams: [...initial] })
    expect(result.current.examAId).toBe('e1')
    expect(result.current.examBId).toBe('e3')
  })
})
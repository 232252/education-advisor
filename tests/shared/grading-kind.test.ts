// =============================================================
// 任务类型归一 — 日常作业模式的数据基础
// 契约: 旧任务 JSON 没有 kind 字段,一律读作「考试卷」(不迁移数据);
//       非法值同样回落考试卷,大小写不宽容(不把 'Homework' 当作业)。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  GRADING_TASK_KINDS,
  isHomeworkTask,
  normalizeGradingKind,
} from '../../src/shared/grading-helpers'
import type { GradingTaskKind } from '../../src/shared/types'

describe('normalizeGradingKind', () => {
  it('合法取值只有考试卷与日常作业两种', () => {
    expect([...GRADING_TASK_KINDS]).toEqual(['exam', 'homework'])
  })

  it('没有 kind 的旧任务读作考试卷', () => {
    expect(normalizeGradingKind(undefined)).toBe('exam')
  })

  it('homework 原样返回', () => {
    expect(normalizeGradingKind('homework')).toBe('homework')
    expect(normalizeGradingKind('exam')).toBe('exam')
  })

  it('非法值回落考试卷', () => {
    for (const bad of ['quiz', 'Homework', '', null, 42, {}]) {
      expect(normalizeGradingKind(bad)).toBe('exam')
    }
  })
})

describe('isHomeworkTask', () => {
  it('只有 kind 为 homework 的任务算日常作业', () => {
    expect(isHomeworkTask({ kind: 'homework' })).toBe(true)
    expect(isHomeworkTask({ kind: 'exam' })).toBe(false)
    expect(isHomeworkTask({})).toBe(false)
    expect(isHomeworkTask({ kind: 'quiz' as GradingTaskKind })).toBe(false)
  })
})

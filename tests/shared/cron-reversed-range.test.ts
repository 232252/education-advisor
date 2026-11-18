// batch 113 — cron 倒序区间必须拒绝
// 缺陷: `50-10 * * * *` start/end 各自在范围内即通过,无 start≤end 检查;
// node-cron 对倒序区间展开为空集 → 任务创建"成功"却永不执行(静默停摆)。

import { describe, expect, it } from 'vitest'
import cron from 'node-cron'
import { validateCronExpression } from '../../src/shared/cron-validate'

describe('validateCronExpression — 倒序区间', () => {
  it('50-10 * * * * 必须拒绝(缺陷形态: 放行)', () => {
    expect(validateCronExpression('50-10 * * * *')).not.toBeNull()
  })

  it('带步进的倒序区间 50-10/2 同样拒绝', () => {
    expect(validateCronExpression('50-10/2 * * * *')).not.toBeNull()
  })

  it('小时字段倒序 23-5 拒绝', () => {
    expect(validateCronExpression('0 23-5 * * *')).not.toBeNull()
  })

  it('6 字段秒段倒序同样拒绝', () => {
    expect(validateCronExpression('50-10 * * * * *')).not.toBeNull()
  })

  it('正常区间放行(回归锚)', () => {
    expect(validateCronExpression('10-50 * * * *')).toBeNull()
    expect(validateCronExpression('0 9-17 * * 1-5')).toBeNull()
    expect(validateCronExpression('5-5 * * * *')).toBeNull()
  })

  it('node-cron 交叉核对: 正常区间两端一致接受', () => {
    expect(cron.validate('10-50 * * * *')).toBe(true)
  })
})
// =============================================================
// batch 91 — cron 表达式校验双端单一来源
// 缺陷: 渲染端 validateCron 支持宏但硬拒 6 字段;主进程
// validateCronExpression 收 5/6 字段但拒宏(node-cron 实测两者都接受)。
// 教师在新建任务表单填 @daily 通过前端校验,提交被主进程拒绝;
// 填 6 字段(带秒)前端直接拦截,主进程却支持 — 双端契约漂移。
// 契约: shared/cron-validate 为唯一结构校验来源,双端薄委托;
// 宏 + 5/6 字段全通过,字段数 <5 / >6 拒绝,与 node-cron 口径交叉验证。
// =============================================================

import cron from 'node-cron'
import { describe, expect, it, vi } from 'vitest'

// task-persistence → utils/logger → log/state 顶层读 app.getPath,
// 须先打桩(与 cron-restore-expression-guard 同模式)
const mocks = vi.hoisted(() => ({
  tmpDir: `${process.env.TEMP || process.env.TMP || '/tmp'}${process.platform === 'win32' ? '\\' : '/'}cron-validate-unified-${Date.now()}`,
}))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.tmpDir, isPackaged: false },
}))

import { validateCronExpression } from '../../src/shared/cron-validate'
import { validateCron } from '../../src/renderer/lib/cron-utils'
import { validateCronExpression as mainValidate } from '../../src/main/services/cron/task-persistence'

describe('shared/cron-validate — 统一契约', () => {
  it('宏表达式通过(node-cron 实测支持)', () => {
    for (const m of ['@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly']) {
      expect(validateCronExpression(m)).toBeNull()
      expect(cron.validate(m)).toBe(true)
    }
  })

  it('宏大小写不敏感 + 前后空白容忍', () => {
    expect(validateCronExpression('  @DAILY  ')).toBeNull()
  })

  it('未知宏拒绝', () => {
    expect(validateCronExpression('@reboot')).toContain('未知宏')
  })

  it('5 字段与 6 字段(带秒)都通过', () => {
    expect(validateCronExpression('0 8 * * *')).toBeNull()
    expect(validateCronExpression('0 30 7 * * *')).toBeNull()
  })

  it('字段数 <5 / >6 拒绝(node-cron 对 7+ 误接受,须先卡字段数)', () => {
    expect(validateCronExpression('0 * *')).toContain('5')
    expect(validateCronExpression('0 0 8 * * * *')).not.toBeNull()
  })

  it('空串/非字符串拒绝', () => {
    expect(validateCronExpression('')).not.toBeNull()
    expect(validateCronExpression('   ')).not.toBeNull()
    expect(validateCronExpression(123)).not.toBeNull()
    expect(validateCronExpression(undefined)).not.toBeNull()
  })

  it('范围/步长/列表错误拒绝(与 node-cron 同口径)', () => {
    for (const bad of ['60 * * * *', '*/0 * * * *', '3x * * * *', '0,,30 * * * *', '* * * 0 *']) {
      expect(validateCronExpression(bad)).not.toBeNull()
      expect(cron.validate(bad)).toBe(false)
    }
  })

  it('6 字段首段为秒: 秒越界拒绝', () => {
    expect(validateCronExpression('60 0 8 * * *')).not.toBeNull()
    expect(validateCronExpression('59 0 8 * * *')).toBeNull()
  })
})

describe('双端委托 — 渲染端 validateCron', () => {
  it('宏通过(原渲染端已支持,回归锚)', () => {
    expect(validateCron('@daily')).toEqual({ valid: true })
  })

  it('6 字段通过(原渲染端硬拒 5 段,主进程却支持 — 漂移修复)', () => {
    expect(validateCron('0 30 7 * * *').valid).toBe(true)
  })

  it('非法表达式返回 {valid:false,error}', () => {
    const r = validateCron('60 * * * *')
    expect(r.valid).toBe(false)
    expect(r.error).toBeTruthy()
  })

  it('与主进程逐例同判(单一来源保证)', () => {
    const cases = [
      '@daily',
      '@reboot',
      '0 8 * * *',
      '0 30 7 * * *',
      '0 * *',
      '0 0 8 * * * *',
      '',
      '60 * * * *',
      '5-1 * * * *',
      '0 0 * * 0-7',
    ]
    for (const expr of cases) {
      expect(validateCron(expr).valid).toBe(mainValidate(expr) === null)
    }
  })
})

describe('双端委托 — 主进程 validateCronExpression', () => {
  it('宏通过(原主进程拒宏,渲染端却放行 — 漂移修复)', () => {
    expect(mainValidate('@daily')).toBeNull()
    expect(mainValidate('@hourly')).toBeNull()
  })

  it('空串错误文案保留既有口径(batch76 契约)', () => {
    expect(mainValidate('')).toContain('expression')
  })

  it('7 字段错误文案含字段数(cron-restore-expression-guard 契约)', () => {
    expect(mainValidate('0 0 8 * * * *')).toContain('字段数')
  })
})
// =============================================================
// batch 148 — 批改任务守卫(task-guards,从 1100 行 service 抽出)
//
// 这些守卫是"防脏输入 / 防路径拼接"的第一道闸,抛错文案经 IPC 信封直接
// 给到教师。抽成纯函数后可直接单测(此前必须起整套任务存储才能覆盖)。
// 同时把批改口径枚举从两处定义收成一处:grading-service 原有一份
// GRADING_STRICTNESS,与 prompt-shared 的 GRADING_MODES 同值重复 ——
// 两侧漂移时会出现"一侧合法、另一侧抛错"。
// =============================================================

import { describe, expect, it } from 'vitest'
import { GRADING_MODES } from '../../src/main/services/grading/prompt-shared'
import {
  assertExamDate,
  assertGradingKind,
  assertGradingMode,
  assertGradingStrategy,
  assertPaperId,
  assertTaskId,
  coerceGradingMode,
  isRecordLike,
  mimeFromExt,
  newGradingId,
  safeStoredName,
  validateRubric,
} from '../../src/main/services/grading/task-guards'
import { utf8ByteLength } from '../../src/shared/text-truncate'
import type { RubricQuestion } from '../../src/shared/types'

const LONE_HIGH = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/
const LONE_LOW = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

const rubricOk = (): RubricQuestion[] => [
  {
    id: 'q-1',
    title: '第一题',
    fullMark: 10,
    order: 1,
    presetMarks: [{ note: '步骤缺失', points: -2 }],
  } as RubricQuestion,
]

describe('id 生成与白名单', () => {
  it('newGradingId 形如 prefix-毫秒-随机段,且逐次唯一', () => {
    const a = newGradingId('grading')
    const b = newGradingId('grading')
    expect(a).toMatch(/^grading-\d+-[a-z0-9]{1,8}$/)
    expect(a).not.toBe(b)
    expect(newGradingId('paper').startsWith('paper-')).toBe(true)
  })

  it('assertTaskId/assertPaperId 拒绝路径拼接与错误前缀', () => {
    expect(() => assertTaskId('grading-1700000000000-abcd')).not.toThrow()
    for (const bad of ['../etc/passwd', 'grading-../../x', 'paper-1', '', 'grading-1/2']) {
      expect(() => assertTaskId(bad)).toThrow()
    }
    expect(() => assertPaperId('paper-1700000000000-abcd')).not.toThrow()
    expect(() => assertPaperId('grading-1')).toThrow()
    expect(() => assertPaperId('paper-..%2f')).toThrow()
  })
})

describe('批改口径/策略白名单', () => {
  it('口径取值域与 prompt-shared 同源(单一来源回归锚)', () => {
    for (const mode of GRADING_MODES) expect(() => assertGradingMode(mode)).not.toThrow()
    expect(() => assertGradingMode(undefined)).not.toThrow()
    expect(() => assertGradingMode('STRICT')).toThrow()
    expect(() => assertGradingMode(123)).toThrow()
  })

  it('策略白名单:四种策略放行,未知值抛错', () => {
    for (const s of ['fast', 'standard', 'dual', 'extreme']) {
      expect(() => assertGradingStrategy(s)).not.toThrow()
    }
    expect(() => assertGradingStrategy(undefined)).not.toThrow()
    expect(() => assertGradingStrategy('turbo')).toThrow()
  })

  it('coerceGradingMode 用于读历史数据:脏值兜底 normal', () => {
    expect(coerceGradingMode('strict')).toBe('strict')
    expect(coerceGradingMode('lenient')).toBe('lenient')
    expect(coerceGradingMode(null)).toBe('normal')
    expect(coerceGradingMode('')).toBe('normal')
  })

  it('任务类型白名单:考试卷/日常作业放行,未知值抛错并报出合法取值', () => {
    for (const kind of ['exam', 'homework']) {
      expect(() => assertGradingKind(kind)).not.toThrow()
    }
    expect(() => assertGradingKind(undefined)).not.toThrow()
    expect(() => assertGradingKind('quiz')).toThrow('非法任务类型: quiz(exam/homework)')
    expect(() => assertGradingKind('Homework')).toThrow('非法任务类型')
    expect(() => assertGradingKind(1)).toThrow('非法任务类型')
  })
})

describe('存储文件名净化', () => {
  it('去路径分隔符/Windows 非法字符/空白', () => {
    expect(safeStoredName('a/b\\c:d*e?f"g<h>i|j k.jpg')).toBe('a_b_c_d_e_f_g_h_i_j_k.jpg')
  })

  it('保留中文', () => {
    expect(safeStoredName('张三-第一页.jpg')).toBe('张三-第一页.jpg')
  })

  it('超长名按码点安全尾截(不劈代理对)', () => {
    const name = `${'a'.repeat(200)}${'😀'.repeat(10)}.jpg`
    const out = safeStoredName(name)
    expect(out.length).toBeLessThanOrEqual(120)
    // 无孤立代理对
    const codes = [...out].map((c) => c.codePointAt(0) ?? 0)
    expect(codes.every((c) => c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff))).toBe(true)
  })

  // batch205: 文件名上限按字节算 —— Linux 数 UTF-8 字节(255),Windows 才数 UTF-16 单元。
  // 此前 120 个汉字 = 120 单元 / 360 字节,Linux 上 copyFile 直接 ENAMETOOLONG,
  // 整批试卷导入失败;Windows 上看不出来。
  it('长中文名按 UTF-8 字节封顶:默认不超过 255 字节,尾部扩展名保留', () => {
    const out = safeStoredName(`${'名'.repeat(200)}.jpg`)
    expect(utf8ByteLength(out)).toBeLessThanOrEqual(255)
    expect(out).toBe(`${'名'.repeat(83)}.jpg`)
    expect(out.length).toBeLessThanOrEqual(120)
  })

  it('调用方可指定字节预算(前缀 / 撞名后缀要占位)', () => {
    const out = safeStoredName(`${'名'.repeat(200)}.jpg`, { maxBytes: 60 })
    expect(utf8ByteLength(out)).toBeLessThanOrEqual(60)
    expect(out).toBe(`${'名'.repeat(18)}.jpg`)
    // 预算小到只够扩展名时,尾截留下来的就是扩展名本身
    expect(safeStoredName('张三.jpg', { maxBytes: 4 })).toBe('.jpg')
    expect(safeStoredName('张三.jpg', { maxBytes: 3 })).toBe('jpg')
  })

  it('ASCII 长名不受字节预算影响(仍是 120 单元尾截)', () => {
    expect(safeStoredName(`${'a'.repeat(200)}.jpg`)).toBe(`${'a'.repeat(116)}.jpg`)
  })

  it('emoji 密集的长名同时受单元与字节两个预算约束且不劈代理对', () => {
    const out = safeStoredName(`${'😀'.repeat(150)}.jpg`)
    expect(out).toBe(`${'😀'.repeat(58)}.jpg`)
    expect(utf8ByteLength(out)).toBeLessThanOrEqual(255)
    expect(LONE_HIGH.test(out)).toBe(false)
    expect(LONE_LOW.test(out)).toBe(false)
  })
})

describe('examDate 门禁', () => {
  it('undefined 放行(不设考试日期),真实日期放行', () => {
    expect(() => assertExamDate(undefined)).not.toThrow()
    expect(() => assertExamDate('2026-09-01')).not.toThrow()
  })

  it('非法历法日期/非字符串拒绝(落盘会让渲染端排序抛错)', () => {
    for (const bad of ['2026-13-01', '2026-02-30', 20260901, '', 'x']) {
      expect(() => assertExamDate(bad)).toThrow('examDate')
    }
  })
})

describe('mimeFromExt / isRecordLike', () => {
  it('图片扩展名映射 MIME,未知回落 jpeg', () => {
    expect(mimeFromExt('.png')).toBe('image/png')
    expect(mimeFromExt('.webp')).toBe('image/webp')
    expect(mimeFromExt('.bmp')).toBe('image/bmp')
    expect(mimeFromExt('.jpg')).toBe('image/jpeg')
    expect(mimeFromExt('.heic')).toBe('image/jpeg')
  })

  it('isRecordLike 只认非 null 对象(数组也算对象)', () => {
    expect(isRecordLike({})).toBe(true)
    expect(isRecordLike([])).toBe(true)
    expect(isRecordLike(null)).toBe(false)
    expect(isRecordLike('x')).toBe(false)
  })
})

describe('validateRubric 结构校验', () => {
  it('合法量规放行(含评分点)', () => {
    expect(() => validateRubric(rubricOk())).not.toThrow()
    expect(() => validateRubric([])).not.toThrow()
  })

  it('非数组/元素非对象拒绝', () => {
    expect(() => validateRubric(null as never)).toThrow('量规必须是数组')
    expect(() => validateRubric([null] as never)).toThrow('必须是对象')
  })

  it('id 空/重复、title 空、满分非正、order 非数字均拒绝', () => {
    const base = rubricOk()
    expect(() => validateRubric([{ ...base[0], id: '' } as RubricQuestion])).toThrow('id 必须非空')
    expect(() =>
      validateRubric([{ ...base[0], id: 'q-1' } as RubricQuestion, { ...base[0], id: 'q-1' } as RubricQuestion]),
    ).toThrow('量规 id 重复')
    expect(() => validateRubric([{ ...base[0], title: '  ' } as RubricQuestion])).toThrow(
      'title 必须非空',
    )
    expect(() => validateRubric([{ ...base[0], fullMark: 0 } as RubricQuestion])).toThrow(
      'fullMark 必须为正数',
    )
    expect(() => validateRubric([{ ...base[0], order: '1' } as never])).toThrow('order 必须为数字')
  })

  it('评分点结构非法拒绝(数组/note/points)', () => {
    const q = rubricOk()[0] as RubricQuestion
    expect(() => validateRubric([{ ...q, presetMarks: {} } as never])).toThrow(
      'presetMarks 必须是数组',
    )
    expect(() => validateRubric([{ ...q, presetMarks: [null] } as never])).toThrow('必须是对象')
    expect(() =>
      validateRubric([{ ...q, presetMarks: [{ note: ' ', points: -1 }] } as never]),
    ).toThrow('note 必须非空')
    expect(() =>
      validateRubric([{ ...q, presetMarks: [{ note: 'x', points: 'a' }] } as never]),
    ).toThrow('points 必须是数字')
  })
})

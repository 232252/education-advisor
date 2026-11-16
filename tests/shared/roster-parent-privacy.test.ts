// =============================================================
// batch 80 — 家长姓名隐私脱敏(两处)
// ① collectPrivacyTexts 登记了 fatherPhone/motherPhone 却漏 fatherName/
//    motherName → 家长真名明文发 LLM(引擎 auto_scan 只补学生名)。
// ② isPiiRosterHeader 正则缺 家长|父亲|母亲|监护人 → read_excel「家长姓名」
//    列不遮蔽,明文给模型。须保持 '姓名'→false(学生姓名另走登记口)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { collectPrivacyTexts, isPiiRosterHeader } from '../../src/shared/roster-profile'

describe('collectPrivacyTexts — 家长姓名登记', () => {
  it('fatherName/motherName 须登记为 person(不明文出域)', () => {
    const items = collectPrivacyTexts('测试戊', {
      fatherName: '张父',
      motherName: '李母',
      fatherPhone: '13500000000',
      motherPhone: '13500000001',
    })
    const persons = items.filter((i) => i.entityType === 'person').map((i) => i.text)
    expect(persons).toContain('张父')
    expect(persons).toContain('李母')
    expect(persons).toContain('测试戊')
    // 家长电话仍登记(回归锚)
    const phones = items.filter((i) => i.entityType === 'phone').map((i) => i.text)
    expect(phones).toContain('13500000000')
    expect(phones).toContain('13500000001')
  })

  it('无家长字段时行为不变(回归锚)', () => {
    const items = collectPrivacyTexts('测试戊', { phone: '13800001111' })
    expect(items.map((i) => i.entityType).sort()).toEqual(['person', 'phone'])
  })
})

describe('isPiiRosterHeader — 家长列遮蔽', () => {
  it('家长/父亲/母亲/监护人姓名列为敏感', () => {
    expect(isPiiRosterHeader('家长姓名')).toBe(true)
    expect(isPiiRosterHeader('父亲姓名')).toBe(true)
    expect(isPiiRosterHeader('母亲姓名')).toBe(true)
    expect(isPiiRosterHeader('监护人')).toBe(true)
    expect(isPiiRosterHeader('家长')).toBe(true)
  })

  it('学生姓名/城市仍非敏感(契约保留)', () => {
    expect(isPiiRosterHeader('姓名')).toBe(false)
    expect(isPiiRosterHeader('学生姓名')).toBe(false)
    expect(isPiiRosterHeader('城市')).toBe(false)
  })

  it('既有敏感列仍遮蔽(回归锚)', () => {
    expect(isPiiRosterHeader('身份证号')).toBe(true)
    expect(isPiiRosterHeader('联系电话')).toBe(true)
    expect(isPiiRosterHeader('家庭住址')).toBe(true)
  })
})
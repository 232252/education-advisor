// =============================================================
// batch 142 — 出生日期/宿舍号列漏遮蔽漏登记(隐私,batch80 同型)
// 缺陷: PII_HEADER_RE 不含 出生/生日/宿舍/床位 → read_excel 把未成年人
// 出生日期与宿舍床位明文给模型;collectPrivacyTexts 不登记 birthDate/
// dormNumber → 隐私引擎对这两字段不脱敏。
// 契约: ①上述列头判敏感;②生日按证件类、宿舍按地点类登记;
// ③学生「姓名」仍非敏感(既有契约保留)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { collectPrivacyTexts, isPiiRosterHeader } from '../../src/shared/roster-profile'

describe('isPiiRosterHeader — 出生日期与宿舍列须遮蔽', () => {
  it.each(['出生日期', '生日', '出生年月', '宿舍号', '宿舍', '床位号', 'birthDate', 'dorm'])(
    '%s → true',
    (h) => {
      expect(isPiiRosterHeader(h)).toBe(true)
    },
  )

  it('学生「姓名」仍非敏感(回归锚)', () => {
    expect(isPiiRosterHeader('姓名')).toBe(false)
    expect(isPiiRosterHeader('学生姓名')).toBe(false)
  })

  it('既有敏感列保持遮蔽(回归锚)', () => {
    expect(isPiiRosterHeader('身份证号')).toBe(true)
    expect(isPiiRosterHeader('家长姓名')).toBe(true)
    expect(isPiiRosterHeader('联系电话')).toBe(true)
  })
})

describe('collectPrivacyTexts — 生日与宿舍须登记脱敏', () => {
  it('birthDate 按证件类登记、dormNumber 按地点类登记', () => {
    const out = collectPrivacyTexts('测试学生', {
      birthDate: '2008-01-01',
      dormNumber: '3栋502',
    })
    expect(out).toContainEqual({ entityType: 'id_card', text: '2008-01-01' })
    expect(out).toContainEqual({ entityType: 'place', text: '3栋502' })
  })

  it('空白值不登记(与既有字段口径一致)', () => {
    const out = collectPrivacyTexts('测试学生', { birthDate: '  ', dormNumber: '' })
    expect(out.some((e) => e.text.trim() === '')).toBe(false)
    expect(out.filter((e) => e.entityType === 'place')).toEqual([])
  })

  it('既有登记项保持不变(回归锚)', () => {
    const out = collectPrivacyTexts('测试学生', {
      phone: '13500000000',
      address: '测试路1号',
      fatherName: '测试家长',
    })
    expect(out).toContainEqual({ entityType: 'person', text: '测试学生' })
    expect(out).toContainEqual({ entityType: 'person', text: '测试家长' })
    expect(out).toContainEqual({ entityType: 'phone', text: '13500000000' })
    expect(out).toContainEqual({ entityType: 'place', text: '测试路1号' })
  })
})
// =============================================================
// batch 90 — 拼音搜索须大小写不敏感
// 缺陷: pinyinScore 用 /^[a-z]+$/ 判定「纯字母查询」,大写或混合大小写
// 输入(ZS / Zhang)直接落进非字母分支返回 -1 → 静默零结果。
// 同页 matchScore 对英文文本是大小写不敏感的,只有拼音层不是 →
// 同一查询在英文姓名上能命中、中文姓名上"无匹配",教师会误判学生不存在。
// 消费点: 学生列表过滤(student-filters)、命令面板(palette-search),
// 两处调用方仅 trim 未归一大小写(Caps Lock 开启即触发)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { pinyinScore } from '../../../src/renderer/lib/pinyin-match'

describe('pinyinScore — 大写/混合大小写查询', () => {
  it('大写首字母 ZS 命中「张三」(缺陷形态返回 -1)', () => {
    expect(pinyinScore('ZS', '张三')).toBeGreaterThan(0)
    expect(pinyinScore('ZS', '张三')).toBe(pinyinScore('zs', '张三'))
  })

  it('大写全拼 ZHANG 命中「张三」', () => {
    expect(pinyinScore('ZHANG', '张三')).toBeGreaterThan(0)
    expect(pinyinScore('ZHANG', '张三')).toBe(pinyinScore('zhang', '张三'))
  })

  it('混合大小写 Zhang 与全小写同分', () => {
    expect(pinyinScore('Zhang', '张三')).toBe(pinyinScore('zhang', '张三'))
  })

  it('全大写子串 ANG 命中(全拼子串分支)', () => {
    expect(pinyinScore('ANG', '张三')).toBeGreaterThan(0)
  })

  it('小写查询行为不变(回归锚)', () => {
    expect(pinyinScore('zs', '张三')).toBe(95)
    expect(pinyinScore('zhang', '张三')).toBe(85)
  })

  it('不存在的拼音仍返回 -1', () => {
    expect(pinyinScore('QWERTY', '张三')).toBe(-1)
    expect(pinyinScore('qwerty', '张三')).toBe(-1)
  })

  it('含汉字/数字/符号的查询不参与拼音层(原行为不变)', () => {
    expect(pinyinScore('张三', '张三')).toBe(-1)
    expect(pinyinScore('ZS3', '张三')).toBe(-1)
    expect(pinyinScore('Z S', '张三')).toBe(-1)
  })

  it('空查询返回 -1', () => {
    expect(pinyinScore('', '张三')).toBe(-1)
  })
})

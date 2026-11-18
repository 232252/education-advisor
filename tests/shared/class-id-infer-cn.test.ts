// batch 113 — inferClassFromLabel 汉字班号(证伪探查候选)
// 探查称 senior/junior 正则仅 (\d+) 不认汉字班号 → 推断失败。
// 但兜底 computeAutoClassId('', t) 经 normalizeClassNoChars(batch71/78)
// 已支持括号/紧邻班的汉字与位值解析。本测试验证兜底真实行为:
// 若全部直接绿,候选不成立,保留为回归锚不改产品代码。

import { describe, expect, it } from 'vitest'
import { inferClassFromLabel } from '../../src/shared/class-id'

describe('inferClassFromLabel — 汉字班号兜底', () => {
  it('高一（四）班 → G10-4', () => {
    expect(inferClassFromLabel('高一（四）班')?.class_id).toBe('G10-4')
  })

  it('九年级三班 → G9-3', () => {
    expect(inferClassFromLabel('九年级三班')?.class_id).toBe('G9-3')
  })

  it('高一（十二）班 → G10-12(位值解析)', () => {
    expect(inferClassFromLabel('高一（十二）班')?.class_id).toBe('G10-12')
  })

  it('高二班 → G11-2(紧邻班汉字)', () => {
    expect(inferClassFromLabel('高二班')?.class_id).toBe('G11-2')
  })

  it('阿拉伯数字行为不变(回归锚)', () => {
    expect(inferClassFromLabel('高一4班')?.class_id).toBe('G10-4')
    expect(inferClassFromLabel('九年级3班')?.class_id).toBe('G9-3')
    expect(inferClassFromLabel('九龙高级中学高一4班')?.class_id).toBe('G10-4')
  })
})
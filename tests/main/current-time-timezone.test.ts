// batch 55 — get_current_time 非法时区崩溃
// 模型常幻觉 timezone:"UTC+8"/"GMT+8",Intl.DateTimeFormat 抛 RangeError
// 未捕获 → 工具中途失败。契约: 非法时区优雅回退,不抛错。

import { describe, expect, it } from 'vitest'
import { getCurrentTimeTool } from '../../src/main/services/utility-tools'

describe('getCurrentTimeTool — 时区容错', () => {
  it('非法时区 UTC+8 不抛错,回退可用时区', async () => {
    const result = await getCurrentTimeTool.execute('t', { timezone: 'UTC+8' })
    const text = typeof result === 'string' ? result : JSON.stringify(result)
    expect(text).toContain('当前时间')
    expect(text).toContain('日期')
  })

  it('合法时区 Asia/Shanghai 正常工作', async () => {
    const result = await getCurrentTimeTool.execute('t', { timezone: 'Asia/Shanghai' })
    const text = typeof result === 'string' ? result : JSON.stringify(result)
    expect(text).toContain('Asia/Shanghai')
  })
})
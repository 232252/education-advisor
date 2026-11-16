// =============================================================
// batch 64 — 三个独立缺陷
// ①paperGroupKey 页码正则前导分隔符可空: "group1/group2"(小组作业照)
//   剥 p+数字后同为 "grou" 误合成一份卷;cup1/cup2 同理。
//   契约: 无分隔符的字母尾数字不是页码标记,各归各组。
// ②roster-file 分隔行识别要求 ≥2 横杠: GFM 合法 "| - | - |" 漏识别,
//   "-" 进名单成假学生。契约: 单横杠分隔行同样剔除。
// ③dingtalk manifest 声称 maxTextLength:4000 但 replyText/流式帧/主动
//   消息全无截断 — 长回复被平台拒收静默丢失。契约: 出站按码点截断
//   4000(与飞书同档,不劈 emoji 代理对)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), initLogger: vi.fn(), getLogFile: vi.fn(() => '') }))

import { groupPaperImportPaths, paperGroupKey } from '../../src/shared/grading-helpers'
import { rosterFromText } from '../../src/main/services/grading/roster-file'
import { DingtalkApiClient } from '../../src/main/services/channels/adapters/dingtalk/api'

describe('paperGroupKey — 页码标记须有词边界', () => {
  it('group1/group2 不误合成一份(小组作业照片各归各组)', () => {
    expect(paperGroupKey('group1.jpg')).not.toBe(paperGroupKey('group2.jpg'))
    const grouped = groupPaperImportPaths(['group1.jpg', 'group2.jpg'])
    expect(grouped).toHaveLength(2)
  })

  it('cup1/cup2 同理不误合', () => {
    expect(paperGroupKey('cup1.jpg')).not.toBe(paperGroupKey('cup2.jpg'))
  })

  it('带分隔符的真页码标记仍归组(既有契约不回归)', () => {
    expect(paperGroupKey('lisi_p1.jpg')).toBe(paperGroupKey('lisi_p2.jpg'))
    expect(paperGroupKey('张三第1页.png')).toBe(paperGroupKey('张三第2页.png'))
    expect(paperGroupKey('lisi-p1.jpg')).toBe(paperGroupKey('lisi-p2.jpg'))
  })
})

describe('rosterFromText — 单横杠 Markdown 分隔行', () => {
  it('| - | - | 分隔行不进名单(GFM 合法形态)', () => {
    const md = ['| 姓名 | 学号 |', '| - | - |', '| 张三 | 001 |', '| 李四 | 002 |'].join('\n')
    const roster = rosterFromText(md)
    expect(roster.map((r) => r.name)).toEqual(['张三', '李四'])
  })

  it('多横杠分隔行照旧剔除(不回归)', () => {
    const md = ['| 姓名 | 学号 |', '| --- | --- |', '| 张三 | 001 |'].join('\n')
    expect(rosterFromText(md).map((r) => r.name)).toEqual(['张三'])
  })
})

describe('dingtalk 出站 — 长度截断(manifest 契约兑现)', () => {
  function clientCapturing() {
    const bodies: Array<Record<string, unknown>> = []
    const fetchImpl = vi.fn(async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>)
      return {
        ok: true,
        status: 200,
        json: async () => ({ errcode: 0 }),
        text: async () => '{"errcode":0}',
      } as Response
    })
    return { client: new DingtalkApiClient({ clientId: 'id', clientSecret: 'sec', fetchImpl }), bodies }
  }

  it('replyText 超长文本截断到 4000 码点(不劈代理对)', async () => {
    const { client, bodies } = clientCapturing()
    const long = '😀'.repeat(5000) // 5000 码点(10000 UTF-16 单元)
    await client.replyText('https://webhook', long)
    const content = ((bodies[0]?.text as { content?: string })?.content) ?? ''
    expect([...content].length).toBeLessThanOrEqual(4100) // 4000 + 截断提示
    // 无孤立代理项(码点截断而非 UTF-16 slice)
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(content)).toBe(false)
  })

  it('短文本原样发送(不误截)', async () => {
    const { client, bodies } = clientCapturing()
    await client.replyText('https://webhook', '短回复')
    expect((bodies[0]?.text as { content?: string })?.content).toBe('短回复')
  })
})
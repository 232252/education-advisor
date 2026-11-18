// batch 113 — 飞书告警出站截断不得劈开代理对
// 缺陷: alerts.truncate 用 text.slice(0, 3500),第 3500 单元恰为高代理时
// 产出孤立代理项,飞书 JSON 消息乱码/拒收。应复用 shared/text-truncate
// 的 truncateUtf16Safe(码点边界回退)。

import { describe, expect, it, vi } from 'vitest'

const settingsMock = vi.hoisted(() => ({
  getSettings: vi.fn(() => ({
    feishu: { appId: 'cli_test', appSecret: 'remote-secret', userOpenId: 'ou_teacher', domain: 'feishu' },
  })),
}))

const keystoreMock = vi.hoisted(() => ({
  getSecret: vi.fn((name: string) => (name === 'feishu-app-secret' ? 'secret-123' : undefined)),
}))

const messagesMock = vi.hoisted(() => ({
  sendTextMessage: vi.fn(),
}))

vi.mock('../../src/main/services/settings-service', () => ({ settingsService: settingsMock }))
vi.mock('../../src/main/services/keystore-service', () => ({ keystoreService: keystoreMock }))
vi.mock('../../src/main/services/feishu/messages', () => ({ sendTextMessage: messagesMock.sendTextMessage }))

import { sendAgentAlert } from '../../src/main/services/feishu/alerts'

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

describe('sendAgentAlert — 截断码点安全', () => {
  it('截断边界恰为 emoji 高代理时整对丢弃,不产出孤立代理', async () => {
    messagesMock.sendTextMessage.mockResolvedValue({ success: true })
    // body 经 `【标题】\n` 前缀后,第 3500 个 UTF-16 单元恰落在 emoji 高代理上:
    // 前缀长度 = 1+4+1+1 = 7(【周报完成】\n),3493 个 'a' + emoji 起于 3500。
    const body = 'a'.repeat(3493) + '😀'.repeat(50)
    await sendAgentAlert('周报完成', body)
    const [, , , text] = messagesMock.sendTextMessage.mock.calls[0]!
    expect(text).toContain('已截断')
    expect(hasLoneSurrogate(text)).toBe(false)
  })

  it('BMP 长文本截断行为不变(回归锚)', async () => {
    messagesMock.sendTextMessage.mockResolvedValue({ success: true })
    await sendAgentAlert('周报完成', '长'.repeat(5000))
    const [, , , text] = messagesMock.sendTextMessage.mock.calls[0]!
    expect(text.length).toBeLessThanOrEqual(3500 + 30)
    expect(text).toContain('已截断')
    expect(hasLoneSurrogate(text)).toBe(false)
  })
})
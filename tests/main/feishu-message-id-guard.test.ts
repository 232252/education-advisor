// batch 128 — 飞书出站消息 code=0 缺 message_id 假成功
// feishuApiRequest 成功后直接 success:true,网关异常返回 {code:0} 无 data
// 时 messageId=undefined 仍报成功 → alerts/cron 记 push sent 教师未收到。
// bitable addBitableRecord 已按 batch126 修同型,此处漏网。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.hoisted(() => ({ feishuApiRequest: vi.fn() }))

vi.mock('../../src/main/services/feishu/request', () => ({
  feishuApiRequest: requestMock.feishuApiRequest,
}))

import { sendTextMessage } from '../../src/main/services/feishu/messages'

describe('sendTextMessage — 缺 message_id 不得假成功', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('code=0 无 message_id 返回失败信封(缺陷形态: success:true)', async () => {
    requestMock.feishuApiRequest.mockResolvedValue({ code: 0, msg: 'ok' })
    const r = await sendTextMessage('cli_a', 'secret', 'ou_user', '文本', 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('message_id')
  })

  it('正常 message_id 照常成功(回归锚)', async () => {
    requestMock.feishuApiRequest.mockResolvedValue({
      code: 0,
      msg: 'ok',
      data: { message_id: 'om_123' },
    })
    const r = await sendTextMessage('cli_a', 'secret', 'ou_user', '文本', 'feishu')
    expect(r.success).toBe(true)
    expect(r.messageId).toBe('om_123')
  })

  it('请求异常照常失败信封(回归锚)', async () => {
    requestMock.feishuApiRequest.mockRejectedValue(new Error('network down'))
    const r = await sendTextMessage('cli_a', 'secret', 'ou_user', '文本', 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('network down')
  })
})
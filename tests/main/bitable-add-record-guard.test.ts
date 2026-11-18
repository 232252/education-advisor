// batch 126 — addBitableRecord code=0 缺 record 仍假成功
// data.data?.record?.record_id 为 undefined 时仍 success:true,
// 同步执行记 success 并重置熔断 — 与 list 侧"部分结果不得假成功"同型。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.hoisted(() => ({ feishuApiRequest: vi.fn() }))

vi.mock('../../src/main/services/feishu/request', () => ({
  feishuApiRequest: requestMock.feishuApiRequest,
}))

import { addBitableRecord } from '../../src/main/services/feishu/bitable'

describe('addBitableRecord — 缺 record 不得假成功', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('code=0 无 record_id 返回失败信封(缺陷形态: success:true)', async () => {
    requestMock.feishuApiRequest.mockResolvedValue({ code: 0, msg: 'ok' })
    const r = await addBitableRecord('cli_a', 'secret', 'appTkn', 'tbl1', { 名: '值' }, 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('record')
  })

  it('正常 record_id 照常成功(回归锚)', async () => {
    requestMock.feishuApiRequest.mockResolvedValue({
      code: 0,
      msg: 'ok',
      data: { record: { record_id: 'rec123' } },
    })
    const r = await addBitableRecord('cli_a', 'secret', 'appTkn', 'tbl1', { 名: '值' }, 'feishu')
    expect(r.success).toBe(true)
    expect(r.recordId).toBe('rec123')
  })

  it('请求异常照常失败信封(回归锚)', async () => {
    requestMock.feishuApiRequest.mockRejectedValue(new Error('network down'))
    const r = await addBitableRecord('cli_a', 'secret', 'appTkn', 'tbl1', { 名: '值' }, 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('network down')
  })
})
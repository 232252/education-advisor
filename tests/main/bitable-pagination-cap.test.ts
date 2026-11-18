// batch 124 — listBitableTables 50 页上限耗尽仍假成功
// 第 50 页仍 has_more:true 时 for 循环自然退出返回 success:true 部分列表,
// 与 batch123 缺 token 静默截断同型(上限路径漏网)。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.hoisted(() => ({ feishuApiRequest: vi.fn() }))

vi.mock('../../src/main/services/feishu/request', () => ({
  feishuApiRequest: requestMock.feishuApiRequest,
}))

import { listBitableTables } from '../../src/main/services/feishu/bitable'

describe('listBitableTables — 上限耗尽不得假成功', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('恒 has_more 到 50 页上限返回错误信封(缺陷形态: 部分列表假成功)', async () => {
    requestMock.feishuApiRequest.mockResolvedValue({
      data: { items: [{ table_id: 't', name: '表' }], has_more: true, page_token: 'pt' },
    })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('上限')
    expect(requestMock.feishuApiRequest).toHaveBeenCalledTimes(50)
  })

  it('上限内正常结束照常成功(回归锚)', async () => {
    requestMock.feishuApiRequest
      .mockResolvedValueOnce({
        data: { items: [{ table_id: 't0', name: '表0' }], has_more: true, page_token: 'pt2' },
      })
      .mockResolvedValueOnce({
        data: { items: [{ table_id: 't1', name: '表1' }], has_more: false },
      })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(true)
    expect(r.tables).toHaveLength(2)
  })
})
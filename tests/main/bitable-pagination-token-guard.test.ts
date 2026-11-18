// batch 123 — listBitableTables has_more=true 缺 page_token 静默截断
// batch114 分页修复边界漏网:服务端返回 has_more:true 无 token 时直接
// break 返回 success:true 的部分表列表,教师选不到目标表且无提示。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.hoisted(() => ({ feishuApiRequest: vi.fn() }))

vi.mock('../../src/main/services/feishu/request', () => ({
  feishuApiRequest: requestMock.feishuApiRequest,
}))

import { listBitableTables } from '../../src/main/services/feishu/bitable'

describe('listBitableTables — 缺令牌不得静默成功', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('has_more=true 无 page_token 返回错误信封(缺陷形态: 部分列表假成功)', async () => {
    requestMock.feishuApiRequest.mockResolvedValueOnce({
      data: { items: [{ table_id: 'tbl0', name: '表0' }], has_more: true },
    })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('分页')
  })

  it('正常 token 链照常聚合(回归锚)', async () => {
    requestMock.feishuApiRequest
      .mockResolvedValueOnce({
        data: { items: [{ table_id: 'tbl0', name: '表0' }], has_more: true, page_token: 'pt2' },
      })
      .mockResolvedValueOnce({
        data: { items: [{ table_id: 'tbl1', name: '表1' }], has_more: false },
      })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(true)
    expect(r.tables).toHaveLength(2)
  })

  it('has_more=false 无 token 照常成功(回归锚)', async () => {
    requestMock.feishuApiRequest.mockResolvedValueOnce({
      data: { items: [{ table_id: 'tbl0', name: '表0' }], has_more: false },
    })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(true)
    expect(r.tables).toHaveLength(1)
  })
})
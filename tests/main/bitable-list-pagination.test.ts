// batch 114 — listBitableTables 无分页,>20 张表静默缺失
// 飞书默认每页 20,原实现只取首页 items 不追 page_token/has_more,
// 多表 app 教师选不到目标表。修复: 循环翻页聚合(设上限防失控)。

import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.hoisted(() => ({ feishuApiRequest: vi.fn() }))

vi.mock('../../src/main/services/feishu/request', () => ({
  feishuApiRequest: requestMock.feishuApiRequest,
}))

import { listBitableTables } from '../../src/main/services/feishu/bitable'

function table(i: number) {
  return { table_id: `tbl${i}`, name: `表${i}` }
}

describe('listBitableTables — 分页聚合', () => {
  beforeEach(() => {
    // resetAllMocks 清实现与 once 队列(clearAllMocks 只清调用记录,
    // 上一用例未消费的 mockResolvedValueOnce 会串到下一用例)
    vi.resetAllMocks()
  })

  it('has_more 时追 page_token 聚合全量(缺陷形态: 只取首页 20 张)', async () => {
    requestMock.feishuApiRequest
      .mockResolvedValueOnce({
        data: { items: Array.from({ length: 20 }, (_, i) => table(i)), has_more: true, page_token: 'pt2' },
      })
      .mockResolvedValueOnce({
        data: { items: [table(20), table(21)], has_more: false },
      })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(true)
    expect(r.tables).toHaveLength(22)
    expect(requestMock.feishuApiRequest).toHaveBeenCalledTimes(2)
    const secondPath = requestMock.feishuApiRequest.mock.calls[1]![0].path as string
    expect(secondPath).toContain('page_token=pt2')
  })

  it('单页无 has_more 行为不变(回归锚)', async () => {
    requestMock.feishuApiRequest.mockResolvedValueOnce({
      data: { items: [table(0)], has_more: false },
    })
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(true)
    expect(r.tables).toHaveLength(1)
    expect(requestMock.feishuApiRequest).toHaveBeenCalledTimes(1)
  })

  it('翻页中途失败返回错误信封不吞(防呆)', async () => {
    requestMock.feishuApiRequest
      .mockResolvedValueOnce({
        data: { items: [table(0)], has_more: true, page_token: 'pt2' },
      })
      .mockRejectedValueOnce(new Error('network down'))
    const r = await listBitableTables('cli_a', 'secret', 'appTkn', 'feishu')
    expect(r.success).toBe(false)
    expect(r.error).toContain('network down')
  })
})
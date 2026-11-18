// batch 120 — CardKit apiFetch 不查 HTTP 状态 + 缺 code 视为成功
// 网关 5xx 返回无 code 的 JSON 时 updateCardElement 返回 true,
// reply-session 的 putOk 兜底不触发,卡片停旧文本终稿丢失。
// feishu/request.ts 已修同型,此处漏网。

import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false },
}))

const fetchMock = vi.hoisted(() => vi.fn())
vi.stubGlobal('fetch', fetchMock)

import { updateCardElement } from '../../src/main/services/channels/adapters/feishu/api'

describe('updateCardElement — HTTP 状态与业务码', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('500 + 无 code JSON 返回 false(缺陷形态: 视为成功)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'gateway' }) })
    expect(await updateCardElement('tok', 'card-1', '文本', 2)).toBe(false)
  })

  it('200 + 缺 code 返回 false(业务响应必须带 code)', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    expect(await updateCardElement('tok', 'card-1', '文本', 2)).toBe(false)
  })

  it('200 + code=0 返回 true(回归锚)', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ code: 0 }) })
    expect(await updateCardElement('tok', 'card-1', '文本', 2)).toBe(true)
  })

  it('200 + 业务错误码返回 false(回归锚)', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ code: 99991400, msg: 'rate limit' }) })
    expect(await updateCardElement('tok', 'card-1', '文本', 2)).toBe(false)
  })
})
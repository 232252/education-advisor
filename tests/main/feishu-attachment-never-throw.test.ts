// batch 137 — saveAttachment 违反"永不抛错"契约
// 头注承诺永不抛错,但 await opts.getAccessToken() 在 try 外,rejection 直接
// 穿透;pipeline 循环中一个附件抛错会中止整批(其余附件与文字都不处理)。
// 契约: 整体 try/catch 转 {ok:false}。

import { fileTmpDir } from './helpers/temp-dir'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/electron-mock')).electronMock())

const downloadMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/services/channels/adapters/feishu/api', () => ({
  downloadResource: downloadMock,
}))

import { saveAttachment } from '../../src/main/services/channels/adapters/feishu/file-receive'

const baseOpts = {
  messageId: 'msg-1',
  fileKey: 'file-1',
  kind: 'file' as const,
  fileName: '名册.xlsx',
  dir: fileTmpDir(),
}

describe('saveAttachment — 永不抛错契约', () => {
  it('getAccessToken rejection 转 ok:false(缺陷形态: 穿透中止整批)', async () => {
    const result = await saveAttachment({
      ...baseOpts,
      getAccessToken: () => Promise.reject(new Error('token service down')),
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('token service down')
    }
  })

  it('getAccessToken 返回 null 照常 ok:false(回归锚)', async () => {
    const result = await saveAttachment({
      ...baseOpts,
      getAccessToken: async () => null,
    })
    expect(result.ok).toBe(false)
  })

  it('downloadResource rejection 同样转 ok:false(一致性)', async () => {
    downloadMock.mockRejectedValueOnce(new Error('download crashed'))
    const result = await saveAttachment({
      ...baseOpts,
      getAccessToken: async () => 'tok',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('download crashed')
    }
  })

  it('downloadResource 返回 null 照常 ok:false(回归锚)', async () => {
    downloadMock.mockResolvedValueOnce(null)
    const result = await saveAttachment({
      ...baseOpts,
      getAccessToken: async () => 'tok',
    })
    expect(result.ok).toBe(false)
  })
})
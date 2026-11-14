// =============================================================
// QQ token — expires_in 脏值防呆
//
// 缺陷: Number("abc") → NaN,expiresAt=NaN 使缓存判断永假,
// 每条消息都重取 token,极易触发官方限流。非有限/非正数应回退 7200s。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import { fetchQqAccessToken } from '../../src/main/services/channels/adapters/qq/token'

function tokenResponse(expiresIn: unknown) {
  return vi.fn(async () => ({
    ok: true,
    json: async () => ({ access_token: 'tk', expires_in: expiresIn }),
    text: async () => '',
  })) as never
}

describe('fetchQqAccessToken — expires_in 防呆', () => {
  it.each([['abc'], [-5], [0], [null], [Number.NaN]])(
    'expires_in=%j 回退默认 7200s(缓存可用)',
    async (bad) => {
      const fetchImpl = tokenResponse(bad)
      const now = Date.now()
      const cache = await fetchQqAccessToken('app', 'secret', fetchImpl)
      // 回退 7200s: 过期时间应在 now+7200s 附近(±5s 容忍执行耗时)
      expect(Math.abs(cache.expiresAt - (now + 7200_000))).toBeLessThan(5000)
      // 缓存判断必须为真: 立即二次调用不再发请求
      const again = await fetchQqAccessToken('app', 'secret', fetchImpl, cache)
      expect(again).toBe(cache)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    },
  )

  it('合法 expires_in 正常生效', async () => {
    const fetchImpl = tokenResponse(600)
    const now = Date.now()
    const cache = await fetchQqAccessToken('app', 'secret', fetchImpl)
    expect(Math.abs(cache.expiresAt - (now + 600_000))).toBeLessThan(5000)
  })

  it('字符串数字(官方偶发字符串)正常解析', async () => {
    const fetchImpl = tokenResponse('3600')
    const now = Date.now()
    const cache = await fetchQqAccessToken('app', 'secret', fetchImpl)
    expect(Math.abs(cache.expiresAt - (now + 3600_000))).toBeLessThan(5000)
  })
})
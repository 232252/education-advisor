// =============================================================
// webui security — tokenFromRequest 对畸形 Cookie 必须防崩溃
//
// 缺陷: decodeURIComponent('%') 抛 URIError,gateway admit 无 try-catch,
// 未鉴权的局域网请求带 `Cookie: ea_k=%` 即可让主进程抛未捕获异常。
// 契约: 畸形编码回退空串(走正常鉴权失败路径),绝不抛错。
// =============================================================

import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { tokenFromRequest } from '../../src/main/services/webui/security'

function reqWithCookie(cookie: string): IncomingMessage {
  return { headers: { cookie } } as unknown as IncomingMessage
}

describe('tokenFromRequest — Cookie 防呆', () => {
  it('正常 cookie 提取令牌', () => {
    expect(tokenFromRequest(reqWithCookie('ea_k=abc123'))).toBe('abc123')
    expect(tokenFromRequest(reqWithCookie('other=1; ea_k=abc123; x=2'))).toBe('abc123')
  })

  it('百分号编码的令牌正常解码', () => {
    expect(tokenFromRequest(reqWithCookie('ea_k=a%2Bb'))).toBe('a+b')
  })

  it.each([['ea_k=%'], ['ea_k=%zz'], ['ea_k=%E0%A4%A'], ['ea_k=abc%']])(
    '畸形编码 %j 不抛错,回退空串或安全前缀',
    (cookie) => {
      let token = ''
      expect(() => {
        token = tokenFromRequest(reqWithCookie(cookie))
      }).not.toThrow()
      expect(typeof token).toBe('string')
    },
  )

  it('无 cookie / 无 ea_k 返回空串', () => {
    expect(tokenFromRequest({ headers: {} } as unknown as IncomingMessage)).toBe('')
    expect(tokenFromRequest(reqWithCookie('other=1'))).toBe('')
  })
})
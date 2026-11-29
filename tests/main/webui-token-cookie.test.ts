// =============================================================
// webui security — tokenFromRequest 对畸形 Cookie 必须防崩溃
//
// 缺陷: decodeURIComponent('%') 抛 URIError,gateway admit 无 try-catch,
// 未鉴权的局域网请求带 `Cookie: ea_k=%` 即可让主进程抛未捕获异常。
// 契约: 畸形编码回退空串(走正常鉴权失败路径),绝不抛错。
// =============================================================

import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { tokenFromRequest, tokensFromRequest } from '../../src/main/services/webui/security'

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

// batch251:tokenFromRequest 只给「第一份」凭据(查询串优先),网关拿它去比对——书签里过期的 ?k=
// 会盖过浏览器记住的有效 Cookie(401,还计一次失败)。网关要能看到请求带来的全部凭据。
describe('tokensFromRequest — 请求带来的全部凭据', () => {
  function req(url: string, headers: Record<string, string>): IncomingMessage {
    return { url, headers } as unknown as IncomingMessage
  }

  it('查询串 / Bearer / X-EA-Token / Cookie 按这个顺序全给出来', () => {
    expect(
      tokensFromRequest(
        req('/?k=from-query', {
          authorization: 'Bearer from-bearer',
          'x-ea-token': 'from-header',
          cookie: 'other=1; ea_k=from-cookie',
        }),
      ),
    ).toEqual(['from-query', 'from-bearer', 'from-header', 'from-cookie'])
  })

  it('只带其中一两种时只给带来的;什么都没有给空表', () => {
    expect(tokensFromRequest(req('/', { cookie: 'ea_k=only-cookie' }))).toEqual(['only-cookie'])
    expect(tokensFromRequest(req('/', { 'x-ea-token': 'only-header' }))).toEqual(['only-header'])
    expect(tokensFromRequest(req('/?k=only-query', {}))).toEqual(['only-query'])
    expect(tokensFromRequest(req('/', {}))).toEqual([])
  })

  it('畸形百分号编码的 Cookie 那一条跳过,不影响其余凭据', () => {
    expect(
      tokensFromRequest(req('/?k=from-query', { cookie: 'ea_k=%E0%A4%A' })),
    ).toEqual(['from-query'])
  })

  it('tokenFromRequest = 列表的第一份(兼容旧调用方)', () => {
    const r = req('/?k=from-query', { cookie: 'ea_k=from-cookie' })
    expect(tokenFromRequest(r)).toBe(tokensFromRequest(r)[0])
    expect(tokenFromRequest(req('/', { cookie: 'ea_k=only-cookie' }))).toBe('only-cookie')
  })
})
// =============================================================
// provider-errors — 「测试连接」失败的报错说人话(纯函数)
// 厂商原样抛回的是一大段:`dsh turn error: 400 {"type":"error",…,"request_id":"…"}`。
// 契约: 拆出状态码 / 错误码 / 厂商的说明,并归到一类;归不出来是 unknown,
// 说明里不得混进 request_id 之类的噪音。
// 夹具取自各家文档与本仓库实测到的形态(stream-mapper.test.ts、2026-12-07 的 MiniMax 400)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { explainProviderError } from '../../src/shared/provider-errors'

/** 2026-12-07 模型页对 MiniMax（中国）点「测试连接」时实际抛回的那一段 */
const MINIMAX_THINKING_400 =
  'dsh turn error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"invalid params, model \\"MiniMax-M3.1-Flash\\" requires adaptive thinking; thinking.type=\\"disabled\\" (including reasoning.effort=none) is not allowed (2013)"},"request_id":"076595e22b453b8bc97b70d78249c683"}'

describe('explainProviderError — 取出状态码、错误码与厂商的说明', () => {
  it('MiniMax 的 2013:状态码、错误码、说明都取到,request_id 不进说明', () => {
    const facts = explainProviderError(MINIMAX_THINKING_400)
    expect(facts.kind).toBe('thinking')
    expect(facts.status).toBe(400)
    expect(facts.code).toBe('2013')
    expect(facts.message).toBe(
      'invalid params, model "MiniMax-M3.1-Flash" requires adaptive thinking; thinking.type="disabled" (including reasoning.effort=none) is not allowed (2013)',
    )
    expect(facts.message).not.toContain('request_id')
    // 原文原样留给「详情」
    expect(facts.raw).toBe(MINIMAX_THINKING_400)
  })

  it('没有 JSON 的说明也认:状态码在前、厂商一句话在后', () => {
    const facts = explainProviderError('dsh turn error: 429 当前订阅套餐暂未开放')
    expect(facts.kind).toBe('plan')
    expect(facts.status).toBe(429)
    expect(facts.message).toBe('当前订阅套餐暂未开放')
    expect(facts.code).toBeUndefined()
  })

  it('正文里没有状态码时为 undefined,说明是去掉前缀后的原文', () => {
    const facts = explainProviderError('dsh turn error: fetch failed')
    expect(facts.status).toBeUndefined()
    expect(facts.message).toBe('fetch failed')
  })

  it('Gemini 把 HTTP 状态放在正文的 code 里', () => {
    const facts = explainProviderError(
      'dsh turn error: {"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}',
    )
    expect(facts.kind).toBe('auth')
    expect(facts.status).toBe(400)
    expect(facts.message).toBe('API key not valid. Please pass a valid API key.')
  })

  it('通用类别名(authentication_error 这类)不算错误码,有信息量的才算', () => {
    expect(
      explainProviderError(
        '401 {"error":{"message":"Authentication Fails","type":"authentication_error","code":"invalid_request_error"}}',
      ).code,
    ).toBeUndefined()
    expect(
      explainProviderError(
        '404 {"error":{"message":"The model `gpt-9` does not exist","type":"invalid_request_error","code":"model_not_found"}}',
      ).code,
    ).toBe('model_not_found')
  })

  it('正文不是 JSON 也不报错,按原文归类', () => {
    const facts = explainProviderError('dsh turn error: 503 Service Unavailable')
    expect(facts).toMatchObject({ kind: 'server', status: 503, message: 'Service Unavailable' })
  })

  it('空串与 undefined 都归 unknown,不抛错', () => {
    expect(explainProviderError('')).toMatchObject({ kind: 'unknown', message: '' })
    expect(explainProviderError(undefined as never)).toMatchObject({ kind: 'unknown' })
  })
})

describe('explainProviderError — 归类', () => {
  it.each([
    // 密钥无效 / 过期(各家写法)
    ['auth', 'dsh turn error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid api key"},"request_id":"x"}'],
    ['auth', '401 {"error":{"message":"Incorrect API key provided: sk-abc***xyz. You can find your API key at https://platform.openai.com.","type":"invalid_request_error","param":null,"code":"invalid_api_key"}}'],
    ['auth', '401 {"error":{"message":"Authentication Fails, Your api key: ****1234 is invalid","type":"authentication_error"}}'],
    ['auth', '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'],
    ['auth', '401 {"error":{"code":"1002","message":"Authorization Token非法，请确认Authorization Token正确传递。"}}'],
    // 当前所在地区不受支持(403,但不是密钥的问题)
    ['region', '403 {"error":{"message":"Country, region, or territory not supported","type":"unsupported_country_region_territory"}}'],
    // 套餐未开放这个模型
    ['plan', '429 {"error":{"code":"1311","message":"当前使用套餐暂未开放该模型，请升级套餐后重试。"}}'],
    ['plan', '403 {"error":{"message":"Your plan does not have access to this model","code":"model_not_available"}}'],
    // 额度 / 余额
    ['quota', '429 {"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}'],
    ['quota', '429 {"error":{"code":"1113","message":"您的账户已欠费，请充值后重试。"}}'],
    ['quota', '403 {"error":{"message":"系统检测到您的账户余额不足，请前往充值页面完成充值。","code":"insufficient_balance"}}'],
    // 限流(额度充足、只是太快)
    ['rateLimit', '429 {"error":{"message":"Rate limit reached for gpt-4o in organization org-x on requests per min (RPM).","type":"requests","code":"rate_limit_exceeded"}}'],
    ['rateLimit', '429 {"error":{"code":"1302","message":"API 调用频率超限，请稍后重试。"}}'],
    ['rateLimit', '429 Too Many Requests'],
    // 模型不存在
    ['notFound', '404 {"error":{"message":"The model `gpt-9` does not exist or you do not have access to it.","type":"invalid_request_error","code":"model_not_found"}}'],
    ['notFound', '404 model not found'],
    // 不能关闭思考(2026-12-07 的那个 400)
    ['thinking', MINIMAX_THINKING_400],
    // 参数不合法
    ['badRequest', '400 {"error":{"message":"Messages: text content must be non-empty.","type":"invalid_request_error"}}'],
    // 服务商故障
    ['server', '500 {"error":{"message":"The server had an error while processing your request.","type":"server_error"}}'],
    ['server', '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'],
    ['server', 'dsh turn error: 502 Bad Gateway'],
    // 连不上
    ['network', 'dsh turn error: Request timed out.'],
    ['network', 'dsh turn error: getaddrinfo ENOTFOUND api.openai.com'],
    ['network', 'dsh turn error: connect ECONNREFUSED 127.0.0.1:8888'],
    ['network', 'dsh turn error: unable to verify the first certificate'],
    ['network', 'dsh turn error: TypeError: fetch failed'],
  ])('%s ← %s', (kind, raw) => {
    expect(explainProviderError(raw).kind).toBe(kind)
  })

  it('本应用自己给的几句也能归对类', () => {
    expect(explainProviderError('No models available for provider: foo')).toMatchObject({
      kind: 'noModel',
      status: undefined,
    })
    expect(explainProviderError('No API key for provider: foo').kind).toBe('noKey')
    expect(explainProviderError('dsh turn error: no adapter registered: provider foo').kind).toBe(
      'noRoute',
    )
    expect(explainProviderError('aborted').kind).toBe('aborted')
  })

  it('归不出来是 unknown,不动原文', () => {
    expect(explainProviderError('something odd happened')).toMatchObject({
      kind: 'unknown',
      message: 'something odd happened',
    })
  })

  it('说明里出现「timeout」这类字样不会把一次 401 误判成连不上', () => {
    expect(
      explainProviderError('401 {"error":{"message":"invalid api key","type":"authentication_error"}}').kind,
    ).toBe('auth')
  })
})

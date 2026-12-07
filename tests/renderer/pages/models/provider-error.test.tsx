// =============================================================
// ProviderError — 「测试连接」失败的报错说人话
// 契约: 一句话中文(按类) + 状态码 / 错误码 + 下一步;厂商的原文要点「详情」才展开,
// 不再把 `dsh turn error: 400 {…}` 整段倾倒在卡片里。
// 归类在 shared/provider-errors(纯函数,单测另见 tests/shared/provider-errors.test.ts)。
// =============================================================

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderError } from '../../../../src/renderer/pages/Models/components/ProviderError'

/** 2026-12-07 模型页对 MiniMax（中国）点「测试连接」时实际抛回的那一段 */
const MINIMAX_THINKING_400 =
  'dsh turn error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"invalid params, model \\"MiniMax-M3.1-Flash\\" requires adaptive thinking; thinking.type=\\"disabled\\" (including reasoning.effort=none) is not allowed (2013)"},"request_id":"076595e22b453b8bc97b70d78249c683"}'
const AUTH_401 =
  'dsh turn error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid api key"},"request_id":"076595e22b453b8bc97b70d78249c683"}'

function mount(error: string) {
  const utils = render(<ProviderError error={error} />)
  return { ...utils, text: () => utils.container.textContent ?? '' }
}

afterEach(cleanup)

describe('ProviderError — 一句话说清 + 原文折叠', () => {
  it('密钥无效:一句话 + 状态码,不把整段 JSON 倾倒出来', () => {
    const { text } = mount(AUTH_401)
    expect(text()).toContain('API Key 无效或已过期')
    expect(text()).toContain('HTTP 401')
    expect(text()).toContain('核对后重新填写')
    expect(text()).not.toContain('request_id')
    expect(text()).not.toContain('dsh turn error')
  })

  it('原文要点「详情」才展开,再点收起', () => {
    const { text } = mount(AUTH_401)
    expect(text()).not.toContain('request_id')
    fireEvent.click(screen.getByRole('button', { name: '详情' }))
    expect(text()).toContain(AUTH_401)
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(text()).not.toContain('request_id')
  })

  it('MiniMax 的 2013:错误码摆出来,说清是模型必须开启思考', () => {
    const { text } = mount(MINIMAX_THINKING_400)
    expect(text()).toContain('错误码 2013')
    expect(text()).toContain('这个模型必须开启思考')
    expect(text()).toContain('HTTP 400')
  })

  it('归不出来的报错:标题是「连接失败」,厂商的说明直接摆在第二行', () => {
    const { text } = mount('dsh turn error: something odd happened')
    expect(text()).toContain('连接失败')
    expect(text()).toContain('something odd happened')
  })

  it('错误换了,一句话跟着换(不缓存上一次的归类)', () => {
    const { rerender, text } = mount(AUTH_401)
    expect(text()).toContain('API Key 无效或已过期')
    rerender(<ProviderError error="dsh turn error: fetch failed" />)
    expect(text()).toContain('连不上服务商')
    expect(text()).not.toContain('API Key 无效或已过期')
  })
})

describe('ProviderError — 文案两本字典都有', () => {
  it('page.models.errors.* 在 zh / en 里的键集合一致,且每一类都有话', () => {
    const dir = join(import.meta.dirname, '..', '..', '..', '..', 'src', 'renderer', 'i18n')
    const read = (name: string): Record<string, string> =>
      JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, string>
    const zh = read('zh.json')
    const en = read('en.json')
    const keys = (dict: Record<string, string>) =>
      Object.keys(dict).filter((key) => key.startsWith('page.models.errors.')).sort()
    expect(keys(en)).toEqual(keys(zh))
    for (const kind of [
      'auth',
      'noKey',
      'region',
      'plan',
      'quota',
      'rateLimit',
      'notFound',
      'thinking',
      'badRequest',
      'server',
      'network',
      'noModel',
      'noRoute',
      'aborted',
      'unknown',
    ]) {
      expect(zh[`page.models.errors.${kind}`], kind).toBeTruthy()
      expect(en[`page.models.errors.${kind}`], kind).toBeTruthy()
    }
    // 英文字典里不夹中文
    for (const key of keys(en)) expect(en[key]).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

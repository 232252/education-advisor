import { describe, expect, it } from 'vitest'
import type { ProviderInfo } from '@shared/types'
import {
  countProviders,
  filterProviders,
  type ProviderFilter,
  splitUnconfigured,
} from '../../../../src/renderer/pages/Models/lib/providers-filter'

function provider(p: Partial<ProviderInfo> & { id: string; name: string }): ProviderInfo {
  return { supportsOAuth: false, hasApiKey: false, modelCount: 1, ...p }
}

const FIXTURE: ProviderInfo[] = [
  provider({ id: 'openai', name: 'OpenAI' }),
  provider({ id: 'zai', name: '智谱 Z.AI（国际）' }),
  provider({ id: 'zai-coding-cn', name: '智谱（中国）' }),
  provider({ id: 'minimax-cn', name: 'MiniMax（中国）' }),
  provider({ id: 'qwen-token-plan-cn', name: '通义千问 Token Plan（中国）' }),
  provider({ id: 'hidden-one', name: 'Hidden', hidden: true }),
]

/** 「全部」这一档的搜索:与旧的 getVisibleProviders 同一口径 */
const searchAll = (term: string): string[] =>
  filterProviders(FIXTURE, term, 'all' as ProviderFilter).map((p) => p.id)

describe('服务商搜索 — 国内厂商别名', () => {
  it('空搜索只排除隐藏项', () => {
    expect(searchAll('')).toEqual(['openai', 'zai', 'zai-coding-cn', 'minimax-cn', 'qwen-token-plan-cn'])
  })

  it('搜「智谱」命中 pi 的 zai / zai-coding-cn', () => {
    expect(searchAll('智谱')).toEqual(['zai', 'zai-coding-cn'])
  })

  it('搜「智谱中国版」命中 zai-coding-cn', () => {
    const ids = searchAll('智谱中国版')
    expect(ids).toContain('zai-coding-cn')
    expect(ids).not.toContain('openai')
  })

  it('搜「中国版」命中所有 CN 厂商', () => {
    expect(searchAll('中国版')).toEqual(['zai-coding-cn', 'minimax-cn', 'qwen-token-plan-cn'])
  })

  it('搜 千问 / zhipu / glm 能命中', () => {
    expect(searchAll('千问')).toEqual(['qwen-token-plan-cn'])
    expect(searchAll('zhipu')).toContain('zai-coding-cn')
    expect(searchAll('glm')).toContain('zai')
  })
})

// 服务商从「两组卡片 + 已隐藏列表」改成一张列表 + 筛选条之后,显示谁由这里决定。
describe('filterProviders — 一张列表 + 筛选条', () => {
  const LIST: ProviderInfo[] = [
    provider({ id: 'openai', name: 'OpenAI', hasApiKey: true }),
    provider({ id: 'zai', name: '智谱 Z.AI（国际）' }),
    provider({ id: 'zai-coding-cn', name: '智谱（中国）', hasApiKey: true }),
    provider({ id: 'minimax-cn', name: 'MiniMax（中国）' }),
    provider({ id: 'hidden-one', name: 'Hidden', hidden: true }),
  ]

  it('全部:不含已隐藏的;已配置的排在前面,组内保持目录顺序', () => {
    expect(filterProviders(LIST, '', 'all').map((p) => p.id)).toEqual([
      'openai',
      'zai-coding-cn',
      'zai',
      'minimax-cn',
    ])
  })

  it('已配置 / 未配置各看各的,都不含已隐藏的', () => {
    expect(filterProviders(LIST, '', 'configured').map((p) => p.id)).toEqual(['openai', 'zai-coding-cn'])
    expect(filterProviders(LIST, '', 'unconfigured').map((p) => p.id)).toEqual(['zai', 'minimax-cn'])
  })

  it('已隐藏:只列隐藏的(隐藏的以前没有密钥,不参与排序)', () => {
    expect(filterProviders(LIST, '', 'hidden').map((p) => p.id)).toEqual(['hidden-one'])
  })

  it('搜索在每一种筛选里都生效(含已隐藏)', () => {
    expect(filterProviders(LIST, '中国版', 'all').map((p) => p.id)).toEqual(['zai-coding-cn', 'minimax-cn'])
    expect(filterProviders(LIST, '中国版', 'configured').map((p) => p.id)).toEqual(['zai-coding-cn'])
    expect(filterProviders(LIST, 'hidden', 'hidden').map((p) => p.id)).toEqual(['hidden-one'])
    expect(filterProviders(LIST, '中国版', 'hidden')).toEqual([])
  })

  it('筛完为空就是空数组,不编一个出来', () => {
    expect(filterProviders([], '', 'all')).toEqual([])
    expect(filterProviders(LIST, '不存在的厂商', 'all')).toEqual([])
  })

  it('筛选条上的数字:各有多少家,不看搜索词', () => {
    expect(countProviders(LIST)).toEqual({ all: 4, configured: 2, unconfigured: 2, hidden: 1 })
    expect(countProviders([])).toEqual({ all: 0, configured: 0, unconfigured: 0, hidden: 0 })
  })
})

// 「全部」里默认把没配密钥的折起来(四十多家里通常只配了两三家),折叠行点开才列全。
describe('splitUnconfigured — 「全部」里默认折起未配置的', () => {
  const LIST: ProviderInfo[] = [
    provider({ id: 'openai', name: 'OpenAI', hasApiKey: true }),
    provider({ id: 'zai', name: '智谱 Z.AI（国际）' }),
    provider({ id: 'zai-coding-cn', name: '智谱（中国）', hasApiKey: true }),
    provider({ id: 'minimax-cn', name: 'MiniMax（中国）' }),
  ]
  const mixed = filterProviders(LIST, '', 'all')
  const ids = (rows: typeof LIST) => rows.map((p) => p.id)

  it('混合:已配置的留下,未配置的折起,各组保持原来的先后', () => {    expect(ids(mixed)).toEqual(['openai', 'zai-coding-cn', 'zai', 'minimax-cn'])
    const { shown, folded } = splitUnconfigured(mixed)
    expect(ids(shown)).toEqual(['openai', 'zai-coding-cn'])
    expect(ids(folded)).toEqual(['zai', 'minimax-cn'])
  })

  it('全都配置过了:没有要折的,原样留下', () => {
    const { shown, folded } = splitUnconfigured(LIST.filter((p) => p.hasApiKey))
    expect(ids(shown)).toEqual(['openai', 'zai-coding-cn'])
    expect(folded).toEqual([])
  })

  it('一家都没配置:全部折起(折叠行照出,列表不算空)', () => {
    const none = filterProviders(LIST, '', 'unconfigured')
    const { shown, folded } = splitUnconfigured(none)
    expect(shown).toEqual([])
    expect(ids(folded)).toEqual(['zai', 'minimax-cn'])
  })

  it('空列表:两个都是空;不改传进来的数组', () => {
    expect(splitUnconfigured([])).toEqual({ shown: [], folded: [] })
    const before = ids(mixed)
    splitUnconfigured(mixed)
    expect(ids(mixed)).toEqual(before)
  })
})

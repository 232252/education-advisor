// =============================================================
// 2026-12-07 — DSH 目录侧的档位表读的是不存在的字段
// ai:list-models 改走 listDshModels 之后，toCatalogModel 从 raw.reasoningLevels 取档位，
// 而 pi-ai 的模型对象只有 thinkingLevelMap → 永远 undefined → 对话工具栏对每个目录模型
// 都放开全部 7 档（含该模型没有的「关」）。
// 契约: 经真实加载路径后，reasoningLevels 由 thinkingLevelMap 算出；
// 不能关闭思考的模型（off: null）不含「关」；不推理的模型只有「关」。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  configureDshCatalogRoot,
  configureDshCatalogSource,
  ensureDshCatalogReady,
} from '../../src/main/services/dsh/dsh-model-catalog'

const root = path.join(fileTmpDir(), `dsh-levels-${Date.now()}`)
const providersDir = path.join(
  root,
  'node_modules',
  '@earendil-works',
  'pi-ai',
  'dist',
  'providers',
)

beforeAll(async () => {
  await fsp.mkdir(providersDir, { recursive: true })
  await fsp.writeFile(
    path.join(providersDir, 'all.js'),
    `export function builtinProviders() {
  return [{
    id: 'test-provider',
    name: 'Test Provider',
    getModels: () => [
      {
        id: 'cannot-turn-off',
        name: 'Cannot Turn Off',
        api: 'anthropic-messages',
        contextWindow: 1000000,
        maxTokens: 524288,
        input: ['text'],
        reasoning: true,
        cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0 },
        thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      {
        id: 'tunable',
        name: 'Tunable',
        api: 'openai-completions',
        contextWindow: 128000,
        maxTokens: 8192,
        input: ['text'],
        reasoning: true,
        cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0 },
        thinkingLevelMap: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high' },
      },
      {
        id: 'plain',
        name: 'Plain',
        api: 'openai-completions',
        contextWindow: 8192,
        maxTokens: 4096,
        input: ['text'],
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  }]
}
`,
    'utf-8',
  )
  configureDshCatalogSource(null)
  configureDshCatalogRoot(root)
})
afterAll(async () => {
  configureDshCatalogSource(null)
  configureDshCatalogRoot('')
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

describe('DSH 目录的思考档位', () => {
  it('由 thinkingLevelMap 算出，不能关闭思考的模型不含「关」', async () => {
    const source = await ensureDshCatalogReady()
    const byId = new Map(source.listModels('test-provider').map((m) => [m.id, m]))
    // 缺陷形态: 读 raw.reasoningLevels → undefined → 工具栏放开全部 7 档
    expect(byId.get('cannot-turn-off')?.reasoningLevels).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(byId.get('tunable')?.reasoningLevels).toEqual(['off', 'low', 'high'])
  })

  it('不推理的模型只有「关」', async () => {
    const source = await ensureDshCatalogReady()
    expect(source.listModels('test-provider').find((m) => m.id === 'plain')?.reasoningLevels).toEqual(
      ['off'],
    )
  })
})

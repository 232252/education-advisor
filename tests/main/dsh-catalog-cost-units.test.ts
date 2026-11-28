// =============================================================
// batch 97 — DSH 目录费用单位差 1e6
// pi-ai 目录 cost 是美元/百万 token,toCatalogModel 直赋
// costPerInputToken(每 token 口径) → 界面 formatCost 再乘 1e6 →
// $0.30 显示 $300000。pi-ai 路径(model-utils)已换算,dsh 目录漏网。
// 契约: 经真实运行时目录加载后 costPerInputToken*1e6 ≈ 目录标价。
// 用临时 catalog root 注入已知 cost 的假 all.js,走真实 toCatalogModel。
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

const root = path.join(fileTmpDir(), `dsh-cost-${Date.now()}`)
const providersDir = path.join(root, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers')

beforeAll(async () => {
  await fsp.mkdir(providersDir, { recursive: true })
  // 假官方目录: 已知标价 input=0.3 output=0.9 cacheRead=0.03 cacheWrite=0.375(美元/百万 token)
  await fsp.writeFile(
    path.join(providersDir, 'all.js'),
    `export function builtinProviders() {
  return [{
    id: 'test-provider',
    name: 'Test Provider',
    getModels: () => [{
      id: 'test-model',
      name: 'Test Model',
      api: 'openai-completions',
      contextWindow: 128000,
      maxTokens: 8192,
      input: ['text'],
      reasoning: false,
      cost: { input: 0.3, output: 0.9, cacheRead: 0.03, cacheWrite: 0.375 },
    }],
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

describe('DSH 目录费用单位', () => {
  it('目录美元/百万 token 换算为每 token,界面乘回百万即标价', async () => {
    const source = await ensureDshCatalogReady()
    const [model] = source.listModels('test-provider')
    expect(model).toBeTruthy()
    expect(model.costPerInputToken * 1_000_000).toBeCloseTo(0.3)
    expect(model.costPerOutputToken * 1_000_000).toBeCloseTo(0.9)
    expect(model.costCacheRead * 1_000_000).toBeCloseTo(0.03)
    expect(model.costCacheWrite * 1_000_000).toBeCloseTo(0.375)
    // 缺陷形态: 直赋 0.3 → *1e6 = 300000
    expect(model.costPerInputToken * 1_000_000).not.toBeCloseTo(300000)
  })
})
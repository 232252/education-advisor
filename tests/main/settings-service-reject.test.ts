// =============================================================
// Settings Service — update() 防御性校验测试
// 覆盖此前未测试的拒绝路径: NaN/Infinity/function/symbol/bigint/
// 超长字符串/对象过深/setCustomModels 非数组
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'

const mocks = vi.hoisted(() => {
  const sep = process.platform === 'win32' ? '\\' : '/'
  // vi.hoisted 早于 import 执行:目录等真被用到时再取(那时助手已加载);同一路径只算一次
  let userDataDir = ''
  const mocks = {
    get userDataDir() {
      return (userDataDir ||= `${fileTmpDir()}${sep}settings-reject-test`)
    },
    getPath: vi.fn((name: string) => {
      if (name === 'userData') return mocks.userDataDir
      throw new Error(`Unexpected path: ${name}`)
    }),
  }
  return mocks
})

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
}))

import { settingsService } from '../../src/main/services/settings-service'

// batch263:文件级收尾先把挂着的写盘落定。最后一组用例里的 reset() 是「立即写盘」且不等结果 ——
// 文件跑完时它可能还没落盘,temp-dir 助手删了目录之后它再把目录建回来(全量结尾偶发一行
// 「补删 ← settings-service-reject.test.ts」)。以前只有第一组 describe 的收尾落定了写盘,后面几组没人等。
// 顶格的 afterAll 晚于助手登记的清理注册、先于它执行(test-teardown-hygiene 守着这一条)。
afterAll(async () => {
  await settingsService.flush()
})

describe('settingsService.update — 类型拒绝', () => {
  beforeAll(async () => {
    await fsp.mkdir(mocks.userDataDir, { recursive: true })
    settingsService.reset()
  })

  it('拒绝 null', () => {
    expect(() => settingsService.update('general.theme', null)).toThrow(/Invalid value type/)
  })

  it('拒绝 undefined', () => {
    expect(() => settingsService.update('general.theme', undefined)).toThrow(/Invalid value type/)
  })

  it('拒绝 function', () => {
    expect(() => settingsService.update('general.theme', () => 'x')).toThrow(
      /Invalid value type/,
    )
  })

  it('拒绝 symbol', () => {
    expect(() => settingsService.update('general.theme', Symbol('s'))).toThrow(
      /Invalid value type/,
    )
  })

  it('拒绝 bigint', () => {
    expect(() => settingsService.update('general.autoUpdate', 10n)).toThrow(/Invalid value type/)
  })

  it('拒绝 NaN', () => {
    expect(() => settingsService.update('chat.maxTokens', NaN)).toThrow(/NaN/)
  })

  it('拒绝 Infinity', () => {
    expect(() => settingsService.update('chat.maxTokens', Infinity)).toThrow(/Infinity/)
  })

  it('拒绝 -Infinity', () => {
    expect(() => settingsService.update('chat.maxTokens', -Infinity)).toThrow(/Infinity/)
  })
})

describe('settingsService.update — 超长字符串 / 对象深度', () => {
  beforeAll(async () => {
    await fsp.mkdir(mocks.userDataDir, { recursive: true })
    settingsService.reset()
  })

  it('拒绝超过 1,000,000 字符的字符串', () => {
    const long = 'a'.repeat(1_000_001)
    expect(() => settingsService.update('general.theme', long)).toThrow(/Value too long/)
  })

  it('接受恰好 1,000,000 字符的字符串(边界)', () => {
    const exact = 'x'.repeat(1_000_000)
    expect(() => settingsService.update('general.dataDir', exact)).not.toThrow()
  })

  it('拒绝深度 > 10 的嵌套对象', () => {
    // 构造深度 11 的对象
    let obj: Record<string, unknown> = { v: 1 }
    for (let i = 0; i < 11; i++) {
      obj = { nested: obj }
    }
    // customModels 是一个对象字段,可以接受对象
    expect(() =>
      settingsService.update('general.dataDir', obj as unknown as string),
    ).toThrow(/depth|Object depth/i)
  })

  it('接受深度 <= 10 的对象', () => {
    let obj: Record<string, unknown> = { v: 1 }
    for (let i = 0; i < 9; i++) {
      obj = { nested: obj }
    }
    // chat.compaction 默认是对象字段,类型校验通过; 深度 10 应被接受
    expect(() =>
      settingsService.update('chat.compaction', obj as unknown as typeof obj),
    ).not.toThrow()
  })

  it('深度计算应识别数组为单层', () => {
    // 数组里的对象不计入额外深度(取决于实现)
    const arr = [{ a: { b: { c: 1 } } }] // 深度有限
    expect(() => settingsService.update('models.enabledModels', arr)).not.toThrow()
  })
})

describe('settingsService.update — dotPath 校验', () => {
  beforeAll(async () => {
    await fsp.mkdir(mocks.userDataDir, { recursive: true })
    settingsService.reset()
  })

  it('空 dotPath 抛错', () => {
    expect(() => settingsService.update('', 'x')).toThrow(/non-empty/)
  })

  it('含空段的 dotPath 抛错', () => {
    expect(() => settingsService.update('general..theme', 'x')).toThrow(/empty segment/)
    expect(() => settingsService.update('.theme', 'x')).toThrow(/empty segment/)
    expect(() => settingsService.update('general.', 'x')).toThrow(/empty segment/)
  })

  it('不存在的 dotPath 抛错(防 typo)', () => {
    expect(() => settingsService.update('general.nonExistent', 'x')).toThrow(/not found/)
    expect(() => settingsService.update('general.typoFeild', 'x')).toThrow(/not found/)
  })

  it('有效 dotPath 正常更新', () => {
    expect(() => settingsService.update('general.theme', 'light')).not.toThrow()
    expect(settingsService.getSettings().general.theme).toBe('light')
  })

  it('嵌套 dotPath 正常更新', () => {
    expect(() => settingsService.update('models.retry.maxRetries', 5)).not.toThrow()
    expect(settingsService.getSettings().models.retry.maxRetries).toBe(5)
  })
})

describe('settingsService.setCustomModels — 校验', () => {
  beforeAll(async () => {
    await fsp.mkdir(mocks.userDataDir, { recursive: true })
    settingsService.reset()
  })

  it('非数组 models 抛错', () => {
    expect(() => settingsService.setCustomModels('openai', 'not array' as unknown as never)).toThrow(
      /must be an array/,
    )
    expect(() => settingsService.setCustomModels('openai', { a: 1 } as unknown as never)).toThrow(
      /must be an array/,
    )
    expect(() => settingsService.setCustomModels('openai', null as unknown as never)).toThrow(
      /must be an array/,
    )
  })

  it('合法数组应被接受', () => {
    expect(() =>
      settingsService.setCustomModels('openai', [{ id: 'gpt-4o', label: 'GPT-4o' }]),
    ).not.toThrow()
    const settings = settingsService.getSettings()
    expect(settings.models.customModels?.openai).toHaveLength(1)
  })

  it('空数组也应被接受', () => {
    expect(() => settingsService.setCustomModels('anthropic', [])).not.toThrow()
    expect(settingsService.getSettings().models.customModels?.anthropic).toEqual([])
  })
})

describe('settingsService — DEFAULT_SETTINGS 不被污染', () => {
  it('多次 update/reset 后,默认值保持不变', () => {
    settingsService.reset()
    settingsService.update('general.theme', 'dark')
    settingsService.update('general.language', 'en-US')
    settingsService.reset()
    const s = settingsService.getSettings()
    // reset 后应回到默认(R169 起默认为 light)
    expect(s.general.theme).toBe('light')
    expect(s.general.language).toBe('zh-CN')
  })
})

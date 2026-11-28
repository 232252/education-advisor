// =============================================================
// batch 153 — Ollama 模型名边界(IPC → 网络)校验
//
// 缺陷:`ollama:pull-model` / `ollama:delete-model` 的 modelName 由渲染端传入,
// 原实现零校验直写 HTTP body:
//   - undefined → JSON.stringify 丢掉 name 字段 → 变成"无名字"的 pull/delete,
//     Ollama 回 4xx,教师只看到泛化失败;
//   - 数字/对象 → body 塞进非字符串,同样 4xx;
//   - 空白名/带空格/控制字符 → 本该在请求前拒掉,不必白跑一次网络;
//   - 非法名进 pull 还会占用唯一 pull 槽(在途守卫)后才失败。
// 契约:非法名不发起网络请求、不占用 pull 槽,直接回可读错误文案。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteModel } from '../../src/main/services/ollama/models'
import { pullModel, type PullState } from '../../src/main/services/ollama/pull'
import { normalizeOllamaModelName } from '../../src/main/services/ollama/validation'

const fetchMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    body: null,
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('normalizeOllamaModelName — 合法形态', () => {
  it('官方常见命名放行(名字:标签 / 注册源路径 / 量化标签)', () => {
    for (const name of [
      'qwen3:1.7b',
      'llama3.2:latest',
      'library/mistral',
      'hf.co/bartowski/Qwen3-8B-GGUF:Q4_K_M',
      'deepseek-r1:7b',
    ]) {
      expect(() => normalizeOllamaModelName(name)).not.toThrow()
    }
  })

  it('首尾空白被 trim 归一', () => {
    expect(normalizeOllamaModelName('  qwen3:1.7b  ')).toBe('qwen3:1.7b')
  })
})

describe('normalizeOllamaModelName — 非法输入全部拒绝', () => {
  it('非字符串(undefined/null/数字/对象/数组)', () => {
    for (const bad of [undefined, null, 123, {}, []]) {
      expect(() => normalizeOllamaModelName(bad)).toThrow('模型名必须是字符串')
    }
  })

  it('空串/纯空白', () => {
    expect(() => normalizeOllamaModelName('')).toThrow('模型名不能为空')
    expect(() => normalizeOllamaModelName('   ')).toThrow('模型名不能为空')
  })

  it('含空格/中文/特殊符号/控制字符/以 - 开头', () => {
    expect(() => normalizeOllamaModelName('qwen 3')).toThrow('非法字符')
    expect(() => normalizeOllamaModelName('模型')).toThrow('非法字符')
    expect(() => normalizeOllamaModelName('qwen;rm -rf /')).toThrow('非法字符')
    expect(() => normalizeOllamaModelName('a\0b')).toThrow('控制字符')
    expect(() => normalizeOllamaModelName('-qwen3')).toThrow('不能以 - 开头')
  })

  it('超长名拒绝', () => {
    expect(() => normalizeOllamaModelName('a'.repeat(201))).toThrow('模型名过长')
  })
})

describe('pullModel — 非法名不发起请求、不占 pull 槽', () => {
  const state = (): PullState => ({ abortController: null })

  it('undefined / 空白 / 对象: 直接回可读错误,且 fetch 未被调用', async () => {
    for (const bad of [undefined as never, '   ', {} as never]) {
      const s = state()
      const r = await pullModel(s, bad, () => {})
      expect(r.success).toBe(false)
      expect(r.error).toBeTruthy()
      expect(fetchMock).not.toHaveBeenCalled()
      // 槽位必须还空着(否则后续合法 pull 会被"已有下载任务在进行中"挡死)
      expect(s.abortController).toBeNull()
    }
  })

  it('合法名: body 带归一后的名字(trim)', async () => {
    const s = state()
    await pullModel(s, '  qwen3:1.7b  ', () => {})
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }]
    expect(JSON.parse(init.body)).toMatchObject({ name: 'qwen3:1.7b' })
  })

  it('在途守卫仍在: 槽已占用时直接拒绝(不覆盖)', async () => {
    const s: PullState = { abortController: new AbortController() }
    const r = await pullModel(s, 'qwen3:1.7b', () => {})
    expect(r.success).toBe(false)
    expect(r.error).toContain('已有下载任务')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('deleteModel — 非法名不发起请求', () => {
  it('空白/非字符串: 可读错误且 fetch 未被调用', async () => {
    for (const bad of ['', '  ', 42 as never]) {
      const r = await deleteModel(bad as never)
      expect(r.success).toBe(false)
      expect(r.error).toBeTruthy()
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })

  it('合法名: 请求 body 带归一后的名字', async () => {
    await deleteModel(' llama3.2:latest ')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }]
    expect(JSON.parse(init.body)).toEqual({ name: 'llama3.2:latest' })
  })
})

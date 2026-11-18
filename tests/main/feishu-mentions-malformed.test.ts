// batch 118 — extractText mentions 畸形元素同步抛错,消息永久丢
// mentions.map(m => m.key) 在 m=null 或 key 非字符串时 TypeError,
// 调用链先 dedup.remember 再无 try/catch 解析,重投也被跳过。
// 与 batch114 修的 text 非字符串完全同型。

import { describe, expect, it } from 'vitest'
import { extractText } from '../../src/main/services/feishu/message-utils'

describe('extractText — mentions 畸形元素', () => {
  it('null 元素不抛且正常提取(缺陷形态: TypeError 消息永久丢)', () => {
    expect(() => extractText('{"text":"你好"}', [null as never])).not.toThrow()
    expect(extractText('{"text":"你好"}', [null as never])).toBe('你好')
  })

  it('key 非字符串元素跳过', () => {
    expect(extractText('{"text":"你好"}', [{ key: 123, name: 'x' } as never])).toBe('你好')
    expect(extractText('{"text":"你好"}', [{ name: 'x' } as never])).toBe('你好')
  })

  it('合法 mentions 照常剥离(回归锚)', () => {
    expect(extractText('{"text":"@_user_1 在吗"}', [{ key: '@_user_1', name: '甲' }])).toBe('在吗')
  })
})
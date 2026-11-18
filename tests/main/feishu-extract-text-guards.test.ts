// batch 114 — extractText 两条入站热路径缺陷
// ①text 非字符串(如 {"text":123})时 raw=123 truthy,cleaned.trim() TypeError;
//   调用链同步无包裹且去重已 remember → 异常后重投也被跳过,消息永久丢。
// ②@占位符按数组顺序删除,短 key 是长 key 前缀时(@_user_1 vs @_user_10)
//   先删短 key 残留 '0' 进入 agent 提示。

import { describe, expect, it } from 'vitest'
import { extractText } from '../../src/main/services/feishu/message-utils'

describe('extractText — 非字符串 text 守卫', () => {
  it('{"text":123} 返回空串不抛(缺陷形态: TypeError 消息永久丢)', () => {
    expect(() => extractText('{"text":123}', [])).not.toThrow()
    expect(extractText('{"text":123}', [])).toBe('')
  })

  it('{"text":{}} / {"text":[]} / {"text":true} 同样安全返回空串', () => {
    expect(extractText('{"text":{}}', [])).toBe('')
    expect(extractText('{"text":[]}', [])).toBe('')
    expect(extractText('{"text":true}', [])).toBe('')
  })

  it('合法字符串 text 行为不变(回归锚)', () => {
    expect(extractText('{"text":"  你好  "}', [])).toBe('你好')
    expect(extractText('{"text":""}', [])).toBe('')
    expect(extractText('不是JSON', [])).toBe('不是JSON')
  })
})

describe('extractText — @占位符前缀碰撞', () => {
  it('@_user_10 不被 @_user_1 抢先删成残留 0(缺陷形态: "0 你好")', () => {
    const mentions = [
      { key: '@_user_1', name: '甲' },
      { key: '@_user_10', name: '癸' },
    ]
    expect(extractText('{"text":"@_user_10 你好"}', mentions)).toBe('你好')
  })

  it('短 key 独立出现仍正常删除(回归锚)', () => {
    const mentions = [
      { key: '@_user_1', name: '甲' },
      { key: '@_user_10', name: '癸' },
    ]
    expect(extractText('{"text":"@_user_1 在吗"}', mentions)).toBe('在吗')
  })

  it('空 key 跳过契约保留(回归锚)', () => {
    expect(extractText('{"text":"你好"}', [{ key: '', name: 'x' }])).toBe('你好')
  })
})
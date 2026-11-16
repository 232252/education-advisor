// =============================================================
// batch 82 — 设置校验须拒收不可 JSON 序列化值(数据丢失)
// getObjectDepth 共享 seen 把循环引用算深度 1,validateUpdate 通过全部
// 校验;写入内存后 persistence JSON.stringify 抛 TypeError 仅记 lastError,
// 此后所有设置修改落盘全败、重启全丢。嵌套 BigInt 同理(顶层 bigint 已拒)。
// 契约: validateUpdate 拒收循环引用/嵌套 BigInt;getObjectDepth(循环)=1 契约不变。
// =============================================================

import { describe, expect, it } from 'vitest'
import { getObjectDepth, validateUpdate } from '../../src/main/services/settings/validation'

describe('validateUpdate — JSON 可序列化守卫', () => {
  it('循环引用对象拒收(防持久化永久瘫痪)', () => {
    const obj: Record<string, unknown> = {}
    obj.self = obj
    expect(() => validateUpdate('models.customModels', obj)).toThrow()
  })

  it('嵌套 BigInt 拒收(JSON.stringify 抛错)', () => {
    expect(() => validateUpdate('models.customModels', { a: BigInt(1) })).toThrow()
  })

  it('正常可序列化对象仍通过(回归锚)', () => {
    expect(() => validateUpdate('models.customModels', {})).not.toThrow()
    expect(() => validateUpdate('general.theme', 'dark')).not.toThrow()
  })
})

describe('getObjectDepth — 循环引用契约不变', () => {
  it('循环引用返回 1(既有契约保留)', () => {
    const obj: Record<string, unknown> = {}
    obj.self = obj
    expect(getObjectDepth(obj)).toBe(1)
  })
})
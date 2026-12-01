// =============================================================
// EAA 命令分类 — replay 是写操作(全量重放会改变分数/排名),
// 必须归入 WRITE_COMMANDS:串行化 + 写后缓存失效钩子。
// =============================================================

import { describe, expect, it } from 'vitest'
import {
  JSON_COMPATIBLE_COMMANDS,
  WRITE_COMMANDS,
} from '../../src/main/services/eaa/command-classification'

describe('WRITE_COMMANDS', () => {
  it('replay 属于写命令(重放改变数据,需串行化与写后失效)', () => {
    expect(WRITE_COMMANDS.has('replay')).toBe(true)
  })

  it('replay 仍保持 JSON 输出分类', () => {
    expect(JSON_COMPATIBLE_COMMANDS.has('replay')).toBe(true)
  })

  it('lab 读写都经桥串行，并保持 JSON 输出', () => {
    expect(WRITE_COMMANDS.has('lab')).toBe(true)
    expect(JSON_COMPATIBLE_COMMANDS.has('lab')).toBe(true)
  })
})
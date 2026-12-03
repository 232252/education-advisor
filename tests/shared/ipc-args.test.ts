import { describe, expect, it } from 'vitest'
import { decodeIpcArgs, encodeIpcArgs } from '../../src/shared/ipc-args'

describe('IPC undefined argument encoding', () => {
  it('records undefined positions without changing explicit null', () => {
    expect(encodeIpcArgs([undefined, null, 'kept'])).toEqual({
      args: [null, null, 'kept'],
      undefinedArgs: [0],
    })
  })

  it('restores valid declared positions', () => {
    expect(decodeIpcArgs([null, null, 'kept'], [0])).toEqual([undefined, null, 'kept'])
  })

  it('keeps ordinary arguments unchanged when metadata is absent', () => {
    expect(encodeIpcArgs([1, null])).toEqual({ args: [1, null] })
    expect(decodeIpcArgs([1, null], undefined)).toEqual([1, null])
  })

  it.each([
    {},
    null,
    '0',
    [0, 0],
    [-1],
    [3],
    [1.5],
    ['2'],
    [Number.MAX_SAFE_INTEGER + 1],
    Array.from({ length: 1025 }, (_, index) => index),
  ])('拒绝畸形或越界的 undefinedArgs：%j', (metadata) => {
    expect(() => decodeIpcArgs([null, null, 'kept'], metadata)).toThrow('invalid undefinedArgs')
  })

  it('元数据不能把非 null 参数改写成 undefined', () => {
    expect(() => decodeIpcArgs(['keep', 42, { ok: true }], [0, 1, 2])).toThrow(
      'invalid undefinedArgs',
    )
  })
})

import { describe, expect, it } from 'vitest'
import { parseJsonStdout } from '../../scripts/lib/eaa-gate-output.mjs'

describe('EAA gate stdout JSON parsing', () => {
  it('只接受 stdout 中的完整 JSON', () => {
    expect(parseJsonStdout({ stdout: '{"mappings":[]}', stderr: '' })).toEqual({
      data: { mappings: [] },
    })
  })

  it('stdout 为空时即使 stderr 是合法 JSON 也失败', () => {
    expect(parseJsonStdout({ stdout: '', stderr: '{"mappings":[]}' })).toEqual({ raw: '' })
  })

  it('stdout 混入警告文本时不截取 JSON', () => {
    expect(parseJsonStdout({ stdout: 'warning\n{"mappings":[]}', stderr: '' })).toEqual({
      raw: 'warning\n{"mappings":[]}',
    })
  })
})

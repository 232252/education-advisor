// =============================================================
// batch 37 — parseProcessOutput 非空坏 JSON 不得假成功
// exitCode=0 但 stdout 非空且 JSON.parse 失败(CLI 警告混入/输出截断),
// 旧逻辑保持 success:true + data:null,上层 extractData 落"(无数据)",
// eaa_score 误报"该生无操行记录"。与 P1-9 空 stdout 同族,非空分支漏掉。
// 契约: 退出码 0 + 非空 stdout + JSON 解析失败 → success:false(可诊断)。
// =============================================================

import { describe, expect, it } from 'vitest'
import { parseProcessOutput } from '../../src/main/services/eaa/output-parser'

describe('parseProcessOutput — 非空坏 JSON', () => {
  it('exitCode=0 + 非空坏 JSON → success:false 且 data:null', () => {
    const r = parseProcessOutput('WARNING: lock busy\n{"partial":', '', 0, true)
    expect(r.success).toBe(false)
    expect(r.data).toBeNull()
  })

  it('exitCode=0 + 合法 JSON → success:true(回归锚)', () => {
    const r = parseProcessOutput<{ ok: boolean }>('{"ok":true}', '', 0, true)
    expect(r.success).toBe(true)
    expect(r.data).toEqual({ ok: true })
  })

  it('exitCode=0 + 空 stdout → 可重试失败 EAA_EMPTY_STDOUT(回归锚)', () => {
    const r = parseProcessOutput('', '', 0, true)
    expect(r.success).toBe(false)
    expect(r.stderr).toContain('[EAA_EMPTY_STDOUT]')
  })

  it('exitCode!=0 → success:false(回归锚,不重试标记)', () => {
    const r = parseProcessOutput('garbage', 'boom', 1, true)
    expect(r.success).toBe(false)
  })

  it('非 JSON 命令坏文本不触发 JSON 分支(回归锚)', () => {
    const r = parseProcessOutput('plain text output', '', 0, false)
    expect(r.success).toBe(true)
    expect(r.data).toBe('plain text output')
  })
})
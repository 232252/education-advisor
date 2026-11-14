// =============================================================
// EAA Tools — 用户值进入 flags 前必须消毒
// safeExecute 的 flags 约定为「程序硬编码、跳过 sanitize」;
// 工具把用户提供的 classId/group/role/reason/since/until 拼进 flags
// 时必须在工具侧先消毒,否则 -- 前缀值被 CLI 当选项解析(参数注入)。
// 对照: addStudentTool 的 classId 走 sanitizeClassId、
//       addEventTool 的 note 走 sanitizeFreeText(正确写法)。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: bridge,
  getErrorMessage: (
    result: { success: boolean; error?: string; stderr?: string },
    fallback: string,
  ) => (!result?.success ? result?.error || result?.stderr || fallback : fallback),
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/eaa-tools-user-values-test'),
    isPackaged: false,
  },
}))

const { setStudentMetaTool, revertEventTool, summaryTool } = await import(
  '../../src/main/services/eaa-tools'
)

beforeEach(() => {
  bridge.execute.mockReset()
  bridge.execute.mockResolvedValue({ success: true, data: { ok: true }, stderr: '', exitCode: 0 })
})

describe('eaa_set_student_meta — 用户值消毒', () => {
  it('classId="--clear-class-id" 必须拒绝,不得被 CLI 当选项', async () => {
    await expect(
      setStudentMetaTool.execute('tc', { name: '张三', classId: '--clear-class-id' }),
    ).rejects.toThrow()
    expect(bridge.execute).not.toHaveBeenCalled()
  })

  it('group="--dry-run" 必须拒绝', async () => {
    await expect(
      setStudentMetaTool.execute('tc', { name: '张三', group: '--dry-run' }),
    ).rejects.toThrow(/--/)
    expect(bridge.execute).not.toHaveBeenCalled()
  })

  it('role 含 shell 元字符必须拒绝', async () => {
    await expect(
      setStudentMetaTool.execute('tc', { name: '张三', role: '班长;rm' }),
    ).rejects.toThrow()
    expect(bridge.execute).not.toHaveBeenCalled()
  })

  it('合法 classId/group/role 原样传递', async () => {
    await setStudentMetaTool.execute('tc', {
      name: '张三',
      classId: 'G7-3',
      group: '第1组',
      role: '班长',
    })
    expect(bridge.execute).toHaveBeenCalledTimes(1)
    const call = bridge.execute.mock.calls[0][0]
    expect(call.command).toBe('set-student-meta')
    expect(call.args).toEqual(['张三', '--class-id', 'G7-3', '--group', '第1组', '--role', '班长'])
  })
})

describe('eaa_revert_event — reason 消毒', () => {
  it('reason="--dry-run" 必须拒绝,不得注入选项', async () => {
    await expect(
      revertEventTool.execute('tc', { event_id: 'E1', reason: '--dry-run' }),
    ).rejects.toThrow(/--/)
    expect(bridge.execute).not.toHaveBeenCalled()
  })

  it('合法 reason 原样传递', async () => {
    await revertEventTool.execute('tc', { event_id: 'E1', reason: '误操作撤销' })
    const call = bridge.execute.mock.calls[0][0]
    expect(call.command).toBe('revert')
    expect(call.args).toEqual(['E1', '--reason', '误操作撤销'])
  })
})

describe('eaa_summary — 日期格式校验', () => {
  it('since="--limit" 必须拒绝', async () => {
    await expect(summaryTool.execute('tc', { since: '--limit' })).rejects.toThrow()
    expect(bridge.execute).not.toHaveBeenCalled()
  })

  it('since="yesterday" 非 YYYY-MM-DD 必须拒绝', async () => {
    await expect(summaryTool.execute('tc', { since: 'yesterday' })).rejects.toThrow()
    expect(bridge.execute).not.toHaveBeenCalled()
  })

  it('合法 since/until 原样传递', async () => {
    await summaryTool.execute('tc', { since: '2026-01-01', until: '2026-01-31' })
    const call = bridge.execute.mock.calls[0][0]
    expect(call.command).toBe('summary')
    expect(call.args).toEqual(['--since', '2026-01-01', '--until', '2026-01-31'])
  })
})
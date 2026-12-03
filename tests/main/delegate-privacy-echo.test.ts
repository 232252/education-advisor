// =============================================================
// batch 95 —【隐私】delegate_to 结果回传把真名送回 main 上下文
// 目标 agent 的 executeAgentRun 末尾 deanonymize(execution.ts:579),
// execution.output 是真名基准态;delegate_to 不经 wrapTool(tools.ts:135),
// capOutput(execution.output) 原样注入 main 的下一轮上下文 → 脱敏运行下
// 真名出域(与 batch93 save_memory 回执同型旁路)。
// 契约: guard 下回传文本真名→化名;入参 task 保持化名传递(目标运行
// prompt 侧自行 anonymize,deanonymize 幂等无害);无 guard 原样。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

const bridgeMock = vi.hoisted(() => ({
  execute: vi.fn(),
  hasPrivacyPassword: vi.fn(),
  getPrivacyPasswordEpoch: vi.fn(() => 0),
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: bridgeMock }))
vi.mock('electron', () => ({
  app: { getPath: () => 'C:/tmp', isPackaged: false },
}))

import { createDelegateToTool } from '../../src/main/services/agent/delegate-tool'
import {
  invalidatePrivacyGuardCache,
  PrivacyGuard,
} from '../../src/main/services/agent/privacy-guard'

const LIST_OUTPUT = {
  mappings: [{ entityType: 'S', pseudonym: 'S_001', realName: '王小明' }],
}

async function makeGuard(): Promise<PrivacyGuard> {
  invalidatePrivacyGuardCache()
  bridgeMock.execute.mockResolvedValue({ success: true, data: LIST_OUTPUT, stderr: '', exitCode: 0 })
  return PrivacyGuard.create()
}

function resultText(r: unknown): string {
  if (typeof r === 'string') return r
  const c = (r as { content?: Array<{ text?: string }> }).content
  return Array.isArray(c) ? c.map((x) => x.text ?? '').join('\n') : JSON.stringify(r)
}

function makeDeps(output: string, status: 'success' | 'error' | 'timeout' = 'success') {
  return {
    validateTarget: vi.fn(() => null),
    isDelegationInProgress: vi.fn(() => false),
    runDelegatedTask: vi.fn(async () => ({
      agentId: 'academic',
      status,
      output,
      durationMs: 1200,
      startedAt: Date.now(),
    })),
    abortDelegatedAgent: vi.fn(async () => true),
  }
}

describe('delegate_to — 结果回传脱敏', () => {
  it('guard 下成功结果回传含化名不含真名', async () => {
    const guard = await makeGuard()
    const deps = makeDeps('分析结论: 王小明数学成绩呈上升趋势,建议保持。')
    const tool = createDelegateToTool(deps as never, { sourceAgentId: 'main' }, guard)
    const r = await tool.execute('c1', {
      target_agent_id: 'academic',
      task: '分析 S_001 近三次数学成绩趋势',
    } as never)
    const text = resultText(r)
    expect(text).toContain('S_001')
    expect(text).not.toContain('王小明')
  })

  it('guard 下超时/失败结果同样脱敏', async () => {
    const guard = await makeGuard()
    for (const status of ['timeout', 'error'] as const) {
      const deps = makeDeps('部分分析: 王小明近期波动较大', status)
      const tool = createDelegateToTool(deps as never, { sourceAgentId: 'main' }, guard)
      const r = await tool.execute('c2', {
        target_agent_id: 'academic',
        task: '分析 S_001',
      } as never)
      const text = resultText(r)
      expect(text).toContain('S_001')
      expect(text).not.toContain('王小明')
    }
  })

  it('无 guard 时回传原样(回归锚)', async () => {
    const deps = makeDeps('分析结论: 王小明数学成绩呈上升趋势。')
    const tool = createDelegateToTool(deps as never, { sourceAgentId: 'main' })
    const r = await tool.execute('c3', {
      target_agent_id: 'academic',
      task: '分析王小明',
    } as never)
    expect(resultText(r)).toContain('王小明')
  })

  it('自委托/嵌套拦截不受影响(回归锚)', async () => {
    const guard = await makeGuard()
    const deps = makeDeps('ok')
    const tool = createDelegateToTool(deps as never, { sourceAgentId: 'main' }, guard)
    const self = await tool.execute('c4', { target_agent_id: 'main', task: 'x' } as never)
    expect(resultText(self)).toContain('拒绝')
    expect(deps.runDelegatedTask).not.toHaveBeenCalled()
  })
})

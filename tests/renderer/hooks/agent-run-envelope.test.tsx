// =============================================================
// batch 27 — runManual 失败信封({success:false})不得进入 settle 等待
// runManual 前置校验失败(agent 不存在/停用)返回 {success:false} 而非
// reject,也不会有任何 agent 事件到达 → session.settle() 挂满 120s
// 封顶,running 卡死两分钟。ChatPage 已修同型,以下三处漏修:
//   useAgentAnalysis / useCommunicationScript / useClassGradesAiAnalysis
// 契约: success:false → 立即报错收尾,settle 一次都不调。
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudentProfileData } from '@shared/types'
import { makeAgent, makeStudent } from '../__fixtures__/make'

const mocks = vi.hoisted(() => ({
  runManual: vi.fn(),
  list: vi.fn(),
  settle: vi.fn(),
  finish: vi.fn(),
  append: vi.fn(),
  resetOutput: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    agent: { runManual: mocks.runManual, list: mocks.list },
    profile: { set: vi.fn() },
  }),
  errText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('../../../src/renderer/hooks/useAgentStreamOutput', () => ({
  useAgentStreamOutput: () => ({
    output: '',
    resetOutput: mocks.resetOutput,
    startSession: () => ({
      append: mocks.append,
      settle: mocks.settle,
      finish: mocks.finish,
    }),
  }),
}))

vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { useAgentAnalysis } from '../../../src/renderer/pages/Students/hooks/useAgentAnalysis'
import { useCommunicationScript } from '../../../src/renderer/pages/Students/hooks/useCommunicationScript'
import { useClassGradesAiAnalysis } from '../../../src/renderer/pages/Classes/hooks/useClassGradesAiAnalysis'

const student = makeStudent()
const profileData = {} as StudentProfileData

beforeEach(() => {
  vi.clearAllMocks()
  mocks.runManual.mockResolvedValue({ success: false, message: 'agent 已停用' })
  mocks.settle.mockResolvedValue(undefined)
  mocks.list.mockResolvedValue([makeAgent({ id: 'academic' })])
})

describe('useAgentAnalysis — runManual 失败信封', () => {
  it('success:false → 不等 settle,立即失败收尾并提示', async () => {
    const { result } = renderHook(() =>
      useAgentAnalysis(student, [makeAgent({ id: 'a1' })], profileData),
    )
    act(() => result.current.toggleAgent('a1'))
    await act(async () => {
      await result.current.runSelected()
    })
    expect(mocks.settle).not.toHaveBeenCalled()
    expect(result.current.aiRunning).toBe(false)
    expect(result.current.aiMessage).toContain('分析失败')
    expect(result.current.aiMessage).toContain('agent 已停用')
  })
})

describe('useCommunicationScript — runManual 失败信封', () => {
  it('success:false → 不等 settle,立即失败收尾并提示', async () => {
    const { result } = renderHook(() =>
      useCommunicationScript(student, [], profileData, [makeAgent({ id: 'a1' })]),
    )
    await act(async () => {
      await result.current.generate()
    })
    expect(mocks.settle).not.toHaveBeenCalled()
    expect(result.current.running).toBe(false)
    expect(result.current.message).toContain('生成失败')
    expect(result.current.message).toContain('agent 已停用')
    expect(result.current.generatedAt).toBeNull()
  })
})

describe('useClassGradesAiAnalysis — runManual 失败信封', () => {
  it('success:false → 不等 settle,立即失败收尾并提示', async () => {
    const { result } = renderHook(() => useClassGradesAiAnalysis())
    await waitFor(() => expect(result.current.agentsReady).toBe(true))
    await act(async () => {
      await result.current.run({
        examName: '期中',
        subjectLabel: '总分',
        stats: {
          examCount: 1,
          studentCount: 1,
          recordedCount: 1,
          recordedLabel: '1/1',
          avgPct: 80,
          lowCount: 0,
          absentCount: 0,
        },
        avgLabel: '80',
        ranked: [],
        watchlist: [],
      })
    })
    expect(mocks.settle).not.toHaveBeenCalled()
    expect(result.current.running).toBe(false)
    expect(result.current.message).toContain('分析失败')
    expect(result.current.message).toContain('agent 已停用')
  })
})
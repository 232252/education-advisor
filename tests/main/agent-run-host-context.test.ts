// =============================================================
// 把这次运行的宿主调用上下文绑给它的工具(run-host-context)
// dsh 是独立子进程: 工具调用经 MCP(主进程里的 HTTP 服务)调回来, 不在发起这次运行的调用的上下文里 ——
// 工具执行时 getCurrentHostCallContext() 是 undefined。第 4 批在真实窗口里走查时照出来: 教师确认请求里
// 没有连接身份与会话号,「这次剩下的也交给你」永远出不来。这里钉住绑定的几条规矩。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() } },
  }),
)

import {
  getCurrentHostCallContext,
  runWithHostCallContext,
  updateCurrentHostCallContext,
} from '../../src/main/ipc/handle'
import { bindRunHostContext } from '../../src/main/services/agent/run-host-context'

type Context = Record<string, unknown> | undefined
type Params = { fail?: boolean; nestedRun?: boolean }
type Probe = {
  name: string
  description: string
  execute: (toolCallId: string, params: Params, signal?: AbortSignal) => Promise<unknown>
}

/** 探针工具: 把执行一开始看到的上下文记下来; nestedRun 时像 delegate_to 那样改写运行号 / 角色号 */
function probeTool(seen: Context[]): Probe {
  return {
    name: 'probe',
    description: '探针',
    execute: async (_toolCallId, params) => {
      seen.push({ ...getCurrentHostCallContext() })
      if (params.nestedRun) {
        updateCurrentHostCallContext({ runId: 'run_nested', agentId: 'academic_advisor' })
      }
      if (params.fail) throw new Error('工具自己报错')
      return { content: [{ type: 'text', text: 'ok' }] }
    },
  }
}

const runContext = {
  principal: 'teacher' as const,
  surface: 'internal-host' as const,
  clientId: 'conn-run',
  sessionId: 'sess-run',
  runId: 'run_1',
  agentId: 'main',
}

describe('bindRunHostContext', () => {
  it('没有上下文的运行(定时任务 / 渠道触发): 工具原样返回, 执行时照旧没有上下文', async () => {
    const seen: Context[] = []
    const tool = probeTool(seen)
    const tools = [tool]
    const bound = bindRunHostContext(tools, undefined)
    expect(bound).toHaveLength(1)
    expect(bound[0]).toBe(tool)
    await bound[0].execute('call-1', {})
    expect(seen).toEqual([{}])
  })

  it('在这次调用之外执行(MCP 调回来时不在调用的上下文里): 工具里拿得到这次运行的上下文', async () => {
    const seen: Context[] = []
    const [bound] = bindRunHostContext([probeTool(seen)], runContext)
    expect(getCurrentHostCallContext()).toBeUndefined()
    await bound.execute('call-1', {})
    expect(seen).toEqual([runContext])
  })

  it('调用处另有一份上下文时, 工具里看到的仍是这次运行的', async () => {
    const seen: Context[] = []
    const [bound] = bindRunHostContext([probeTool(seen)], runContext)
    await runWithHostCallContext(
      { principal: 'readonly', clientId: 'conn-other' },
      () => bound.execute('call-1', {}),
    )
    expect(seen).toEqual([runContext])
  })

  it('每次调用各绑一份副本: 调用里改写的运行号 / 角色号不污染传入的那份, 也不带到下一次调用', async () => {
    const seen: Context[] = []
    const context = { ...runContext }
    const [bound] = bindRunHostContext([probeTool(seen)], context)
    await bound.execute('call-1', { nestedRun: true })
    await bound.execute('call-2', {})
    expect(context).toEqual(runContext)
    expect(seen).toEqual([runContext, runContext])
  })

  it('工具的其余字段与返回值不变, 工具自己的报错原样抛出', async () => {
    const tool = { ...probeTool([]), parameters: { type: 'object' } }
    const [bound] = bindRunHostContext([tool], runContext)
    expect(bound).toMatchObject({ name: 'probe', description: '探针', parameters: tool.parameters })
    await expect(bound.execute('call-1', {})).resolves.toEqual({
      content: [{ type: 'text', text: 'ok' }],
    })
    await expect(bound.execute('call-2', { fail: true })).rejects.toThrow('工具自己报错')
  })

  it('原工具对象不被改动', () => {
    const tool = probeTool([])
    const original = tool.execute
    const [bound] = bindRunHostContext([tool], runContext)
    expect(tool.execute).toBe(original)
    expect(bound).not.toBe(tool)
  })

  it('toolCallId / 参数 / 中止信号原样交给工具(是同一个对象, 没有抄一份; 没给信号就是没有)', async () => {
    const calls: { toolCallId: string; params: unknown; signal: unknown }[] = []
    const tool: Probe = {
      name: 'probe',
      description: '探针',
      execute: async (toolCallId, params, signal) => {
        calls.push({ toolCallId, params, signal })
        return 'done'
      },
    }
    const [bound] = bindRunHostContext([tool], runContext)
    const controller = new AbortController()
    const params = { fail: false }
    await expect(bound.execute('call-9', params, controller.signal)).resolves.toBe('done')
    await expect(bound.execute('call-10', {})).resolves.toBe('done')
    expect(calls.map((c) => c.toolCallId)).toEqual(['call-9', 'call-10'])
    expect(calls[0].params).toBe(params)
    expect(calls[0].signal).toBe(controller.signal)
    expect(calls[1].signal).toBeUndefined()
  })
})

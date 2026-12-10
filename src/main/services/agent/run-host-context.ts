// =============================================================
// 把这次运行的宿主调用上下文绑给它的工具
//
// dsh 是独立子进程: 它调工具是经 MCP(tool-bridge 起的、主进程内的 HTTP 服务)调回来的,
// 执行时不在发起这次运行的那条连接的调用上下文里 —— getCurrentHostCallContext() 是 undefined。
// 于是教师确认拿不到发起连接与会话号: 确认请求点不了名,「这次剩下的也交给你」登记不上(ADR 0023);
// 在工具里发出的事件也补不上发起连接(ADR 0010 修订第 8 条)。
//
// 每次工具调用各绑一份副本: delegate_to 之类在工具里再起一次运行时, 会改写上下文里的运行号与角色号,
// 不能让它改到这次运行的那份、也不能带到同一运行的下一次工具调用。
// 上下文只能来自发起运行的那次调用(网关从连接上定的), 不从模型给的参数里取。
// 没有上下文的运行(定时任务、渠道触发)原样返回。
// =============================================================

import { runWithHostCallContext, type WebUiInvokeContext } from '../../ipc/handle'

type Executable = {
  execute: (toolCallId: string, params: never, signal?: AbortSignal) => Promise<unknown>
}

/**
 * 给每个工具的 execute 套一层: 在这次运行的宿主调用上下文的副本里执行。
 * 工具对象另建一个(展开原字段再换 execute), 原对象不动; 没有上下文时工具数组原样返回。
 */
export function bindRunHostContext<T extends Executable>(
  tools: readonly T[],
  context: WebUiInvokeContext | undefined,
): T[] {
  if (!context) return [...tools]
  return tools.map((tool) => ({
    ...tool,
    execute: (toolCallId: string, params: never, signal?: AbortSignal) =>
      runWithHostCallContext({ ...context }, () => tool.execute(toolCallId, params, signal)),
  })) as T[]
}

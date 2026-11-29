// =============================================================
// EAA CLI 结果里「报了失败」的识别 — 共用件
//
// EAA CLI 对 privacy 子命令(init / load / list / add / dryrun / backup)失败时仍退出码 0、
// success:true,错误信息放在 data 字段里、以 "❌" 开头。
// batch254:privacy 处理器此前只在主进程内部就地认这个标记(决定要不要缓存密码),
// 交给渲染层的还是原信封 —— 渲染层只看 success,密码错误时界面照样显示「已解锁」。
// 现在 CLI 结果一进门就归一:报了失败一律转成失败信封,主进程与渲染层看同一个 success。
// =============================================================

export const CLI_FAILURE_MARK = '❌'

/** CLI 在 data 里报了失败时,给出去掉标记的消息;否则 null */
export function cliFailureMessage(result: { data?: unknown }): string | null {
  if (typeof result.data !== 'string') return null
  const text = result.data.trim()
  if (!text.startsWith(CLI_FAILURE_MARK)) return null
  return text.slice(CLI_FAILURE_MARK.length).trim()
}

/**
 * 把 CLI 的结果归一成信封:报了失败 → { success:false, data: 消息, error: 消息 },其余字段保留
 * (data 用消息,是沿本模块「失败信封的文案放 data」的既有约定 —— 渲染层 getErrorMessage 优先读 data)。
 * 没报失败的原对象返回。
 */
export function normalizeCliResult<T extends { success: boolean; data?: unknown }>(result: T): T {
  if (!result.success) return result
  const message = cliFailureMessage(result)
  if (message === null) return result
  return { ...result, success: false, data: message, error: message } as T
}

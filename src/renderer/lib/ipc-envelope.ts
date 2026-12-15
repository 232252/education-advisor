// =============================================================
// ipc-envelope — IPC 结果信封的共用解包件
//
// 主进程的 handleIpc 把 handler 的抛错转成 { success:false, error },所以对渲染层来说
// 「失败」的正常形状就是失败信封,不是 reject。useMultiLoader 只在 fetcher throw 时把这个 key
// 记进 errors;fetcher 若把失败信封落成兜底值,页面已有的「N 项数据加载失败」条就永远不出现,
// 失败看起来和「没数据」一模一样。
// batch255:Dashboard / 学业 / 班级成绩分析五个 hook 都是这样写的;原来另有一个语义相反的
// unwrapApiData(失败落兜底),已并入这里 —— 同一件事只留一种解包方式。
//
// 失败原因散落在四个字段上(CLI 的 TEXT_OUTPUT 命令在 data、JSON 命令在 stderr、
// handleIpc 兜底在 error、个别 handler 在 message),取法只留这一处。
// =============================================================

export interface IpcEnvelope<T> {
  success: boolean
  data?: T | null
  error?: string
  stderr?: string
  message?: string
}

/**
 * 从失败信封里取原因文本:非空字符串 data → stderr → error → message;都没有给 fallback。
 * 按优先级取第一个非空的,不做拼接(四个字段同时有值时多半是同一件事的复述)。
 * 只有空白的字段不算原因 —— 原样取值(不 trim 结果),CLI 输出的换行留给调用方处理。
 */
export function envelopeFailureText(result: Partial<IpcEnvelope<unknown>>, fallback = ''): string {
  const has = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
  if (has(result.data)) return result.data
  if (has(result.stderr)) return result.stderr
  if (has(result.error)) return result.error
  if (has(result.message)) return result.message
  return fallback
}

/** 失败信封转成的错误:message 里带标签与原因,页面和日志都读得懂 */
export class IpcEnvelopeError extends Error {
  constructor(
    readonly label: string,
    readonly envelope: IpcEnvelope<unknown>,
  ) {
    super(`${label}: ${envelopeFailureText(envelope, '未给出原因')}`)
    this.name = 'IpcEnvelopeError'
  }
}

/**
 * 信封成功 → data(成功但没有 data 时给 fallback:合法的「没有」不算失败);
 * 信封失败 → throw IpcEnvelopeError(交 useMultiLoader 记进 errors)。
 */
export function unwrapOrThrow<T>(res: IpcEnvelope<T>, fallback: T, label: string): T {
  if (!res.success) throw new IpcEnvelopeError(label, res)
  return res.data === undefined || res.data === null ? fallback : res.data
}

/**
 * 给「成功是裸数组、失败是失败信封」的 IPC 用(如 ai:list-providers):
 * 数组原样给;失败信封转成 IpcEnvelopeError 抛出。
 * 2026-12-15:这类 IPC 以前靠处理端 `() => []` 兜底,失败到页面上就是「没有匹配的服务商」
 * (首次启动解压运行组件之前进模型页, 真机复现);处理端改回失败信封后在这里转成失败。
 */
export async function arrayOrThrow<T>(
  call: Promise<T[] | IpcEnvelope<T[]>>,
  label: string,
): Promise<T[]> {
  const res = await call
  if (Array.isArray(res)) return res
  throw new IpcEnvelopeError(label, res)
}

/** 给界面看的「原因」:信封错误取原因本身(不带标签),其它错误取 message;都没有给兜底 */
export function failureReason(err: unknown, fallback = ''): string {
  if (err instanceof IpcEnvelopeError) return envelopeFailureText(err.envelope, fallback)
  if (err instanceof Error && err.message) return err.message
  return typeof err === 'string' && err ? err : fallback
}

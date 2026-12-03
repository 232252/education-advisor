// =============================================================
// IPC 参数序列化 — 保留 JSON 无法表达的顶层 undefined
// Electron 原生 IPC 会原样传递 undefined；WebUI 走 JSON 后会变成 null。
// 用单独的索引元数据恢复，避免把合法的 null 误判为 undefined。
// =============================================================

export interface EncodedIpcArgs {
  args: unknown[]
  undefinedArgs?: number[]
}

/** 将顶层 undefined 替换为 null，并记录其位置。 */
export function encodeIpcArgs(args: unknown[]): EncodedIpcArgs {
  const undefinedArgs: number[] = []
  const encoded = args.map((arg, index) => {
    if (arg !== undefined) return arg
    undefinedArgs.push(index)
    return null
  })
  return undefinedArgs.length > 0 ? { args: encoded, undefinedArgs } : { args: encoded }
}

const MAX_UNDEFINED_ARGS = 1024

/** 校验并恢复客户端声明的顶层 undefined 参数位置。 */
export function decodeIpcArgs(args: unknown[], undefinedArgs: unknown): unknown[] {
  const decoded = [...args]
  if (undefinedArgs === undefined) return decoded
  if (!Array.isArray(undefinedArgs) || undefinedArgs.length > MAX_UNDEFINED_ARGS) {
    throw new Error('invalid undefinedArgs')
  }
  if (undefinedArgs.length > decoded.length) throw new Error('invalid undefinedArgs')
  const seen = new Set<number>()
  for (const index of undefinedArgs) {
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= decoded.length ||
      decoded[index] !== null ||
      seen.has(index)
    ) {
      throw new Error('invalid undefinedArgs')
    }
    seen.add(index)
    decoded[index] = undefined
  }
  return decoded
}

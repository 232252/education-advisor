interface HostErrorFields {
  code?: unknown
  capability?: unknown
  recoverAction?: unknown
  reason?: unknown
}

/**
 * WebUI ACL 拒绝保留结构化原因(code/capability/recoverAction),而不是只显示通用失败文案。
 * 普通错误仍使用原有 fallback,避免改变桌面行为。
 */
export function hostErrorText(err: unknown, fallback: string): string {
  const fields = err && typeof err === 'object' ? (err as HostErrorFields) : undefined
  const code = typeof fields?.code === 'string' ? fields.code : undefined
  if (code !== 'CAPABILITY_DENIED' && code !== 'NATIVE_CAPABILITY_DENIED') {
    return fallback
  }
  const capability = typeof fields?.capability === 'string' ? fields.capability : undefined
  const recoverAction = typeof fields?.recoverAction === 'string' ? fields.recoverAction : undefined
  const reason =
    typeof fields?.reason === 'string'
      ? fields.reason
      : err instanceof Error
        ? err.message
        : String(err ?? '')
  const detail = [code, capability, recoverAction, reason]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  return `${fallback}: ${detail}`
}

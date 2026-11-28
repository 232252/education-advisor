// =============================================================
// _shared/acl — DM/group allow/deny/pending gate (QwenPaw ACL)
// =============================================================

export type AclMode = 'open' | 'allowlist' | 'deny'
export type AclDecision = 'allow' | 'deny' | 'pending'

export interface AclPolicy {
  dm: AclMode
  group: AclMode
  /** Explicit allow list (sender or chat ids) */
  allowFrom: string[]
  /** Explicit deny list (always blocks) */
  denyFrom?: string[]
  /** Pending approval ids (treated as deny with pending reason) */
  pendingFrom?: string[]
  requireMention?: boolean
}

export interface AclCheckInput {
  chatType: 'p2p' | 'group'
  senderId: string
  chatId?: string
  /** Whether the bot was @mentioned (group) */
  mentioned?: boolean
}

export interface AclCheckResult {
  decision: AclDecision
  reason?: string
}

function norm(id: string): string {
  return id.trim().toLowerCase()
}

function inList(list: string[] | undefined, id: string): boolean {
  if (!list?.length) return false
  const n = norm(id)
  return list.some((x) => norm(x) === n)
}

/**
 * Evaluate ACL for an inbound message.
 * Deny list wins; pending is deny-with-pending; allowlist requires match.
 */
export function checkAcl(policy: AclPolicy, input: AclCheckInput): AclCheckResult {
  const { senderId, chatId, chatType, mentioned } = input
  if (inList(policy.denyFrom, senderId) || (chatId && inList(policy.denyFrom, chatId))) {
    return { decision: 'deny', reason: 'sender_denied' }
  }
  if (inList(policy.pendingFrom, senderId)) {
    return { decision: 'pending', reason: 'awaiting_approval' }
  }

  const mode = chatType === 'p2p' ? policy.dm : policy.group
  if (mode === 'open') {
    if (chatType === 'group' && policy.requireMention && !mentioned) {
      return { decision: 'deny', reason: 'mention_required' }
    }
    return { decision: 'allow' }
  }
  if (mode === 'deny') {
    return { decision: 'deny', reason: 'chat_type_denied' }
  }
  // allowlist
  const allowed =
    inList(policy.allowFrom, senderId) || (chatId ? inList(policy.allowFrom, chatId) : false)
  if (!allowed) {
    return { decision: 'deny', reason: 'not_in_allowlist' }
  }
  if (chatType === 'group' && policy.requireMention && !mentioned) {
    return { decision: 'deny', reason: 'mention_required' }
  }
  return { decision: 'allow' }
}

const ACL_MODES: readonly AclMode[] = ['open', 'allowlist', 'deny']

/**
 * ACL 模式下拉选项 —— 各渠道 manifest 的 configSchema 直接引用,不再手抄
 * (batch202:原来是自由文本框,教师手输 "AllowList"/"白名单" 会被静默当成 open)。
 */
export const ACL_MODE_OPTIONS: { value: AclMode; label: string }[] = [
  { value: 'open', label: '开放(不限制)' },
  { value: 'allowlist', label: '白名单(仅允许名单内)' },
  { value: 'deny', label: '关闭(不响应)' },
]

export interface PolicyFromConfigOptions {
  /**
   * 模式字段出现非法值时的上报钩子(渠道侧接日志)。
   * batch202:非法值按 deny 处理(fail-closed)—— 访问控制的配置错误不能变成
   * 「不限制」:教师以为设了白名单,实际谁都能跟机器人聊、花教师的额度。
   */
  onInvalid?: (field: string, value: unknown) => void
}

export function policyFromConfig(
  config: Record<string, unknown>,
  opts: PolicyFromConfigOptions = {},
): AclPolicy {
  const parseList = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.map(String).filter(Boolean)
    if (typeof v === 'string') {
      return v
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    }
    return []
  }
  const mode = (v: unknown, field: string): AclMode => {
    // 未配置(null/undefined/空白)= 不限制,与历史行为一致
    if (v === undefined || v === null) return 'open'
    if (typeof v !== 'string') {
      opts.onInvalid?.(field, v)
      return 'deny'
    }
    const s = v.trim().toLowerCase()
    if (!s) return 'open'
    if ((ACL_MODES as readonly string[]).includes(s)) return s as AclMode
    opts.onInvalid?.(field, v)
    return 'deny'
  }
  return {
    dm: mode(config.aclDm ?? config.dmPolicy, 'aclDm'),
    group: mode(config.aclGroup ?? config.groupPolicy, 'aclGroup'),
    allowFrom: parseList(config.allowFrom),
    denyFrom: parseList(config.denyFrom),
    pendingFrom: parseList(config.pendingFrom),
    requireMention: Boolean(config.requireMention),
  }
}

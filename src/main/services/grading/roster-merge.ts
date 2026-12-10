// =============================================================
// 花名册合并(纯函数, 不依赖 electron): 多处来源的学生名单按姓名合并去重。
// 一键全包(autopilot)与对话里的开批工具共用 —— 靠前的来源在前, 同名的别名取并集。
// =============================================================

import type { StudentCandidate } from '@shared/grading-helpers'

/** 多份花名册合并去重(姓名为准,别名并集,靠前的来源保持顺序) */
export function mergeRosters(
  ...groups: readonly (readonly StudentCandidate[])[]
): StudentCandidate[] {
  const byName = new Map<string, StudentCandidate>()
  for (const s of groups.flat()) {
    const existing = byName.get(s.name)
    if (!existing) {
      byName.set(s.name, {
        name: s.name,
        aliases: s.aliases && s.aliases.length > 0 ? [...s.aliases] : undefined,
      })
      continue
    }
    const aliases = [...new Set([...(existing.aliases ?? []), ...(s.aliases ?? [])])]
    existing.aliases = aliases.length > 0 ? aliases : undefined
  }
  return [...byName.values()]
}

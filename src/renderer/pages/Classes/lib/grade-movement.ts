// =============================================================
// Class grade movement — improved / declined / flat from two-exam deltas
// =============================================================

/** Count students by totalScoreDelta sign. Null deltas are ignored. */
export function summarizeScoreMovement(comps: Array<{ totalScoreDelta: number | null }>): {
  improved: number
  declined: number
  flat: number
} {
  let improved = 0
  let declined = 0
  let flat = 0
  for (const s of comps) {
    // batch138: == null 兼判 undefined — 损坏缓存/旧持久化形状的 undefined
    // delta 原落 else flat++,"未录入"被计为持平(class-grades-ai-prompt 同口径)。
    if (s.totalScoreDelta == null) continue
    if (s.totalScoreDelta > 0) improved++
    else if (s.totalScoreDelta < 0) declined++
    else flat++
  }
  return { improved, declined, flat }
}

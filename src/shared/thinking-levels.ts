// 对话工具栏的思考档。界面列哪些档、这一轮实际发哪一档、写进 dsh profile 的
// reasoningEfforts，三件事都从这一份算：目录（pi-ai 的 thinkingLevelMap）在 app 与
// dsh 两边的缺省规则并不一样，各写各的就会像 2026-12-07 的 400 / 2013 那样写反。
// 语义对照表见 ADR 0017。

/** 与 dsh 0.2.2 的 THINKING_LEVELS 一致（rc.1 与 rc.5 相同），含目录里的 max。
 * 一致性由 dsh/__tests__/thinking-levels-pin.test.ts 对照真实安装包守卫。 */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export type ThinkingLevelName = (typeof THINKING_LEVELS)[number]

/**
 * pi-ai 目录里一个模型的档位表：档位名 → 发给厂商的值。
 * `null` = 该模型不走这档；没写的键走 pi-ai 的缺省（见 DEFAULTED_WHEN_ABSENT）。
 */
export type ThinkingLevelMap = Readonly<Partial<Record<string, string | null | undefined>>>

/**
 * 目录没写某一档时 pi-ai 的缺省：off / minimal / low / medium / high 算可用，xhigh / max 不算。
 * minimal 虽然也算可用，但各协议对「没写的 minimal」译法不一（Anthropic 协议会发成 low），
 * app 有意不列——少一档，不发一个可能被拒的值。
 */
const DEFAULTED_WHEN_ABSENT: ReadonlySet<ThinkingLevelName> = new Set<ThinkingLevelName>([
  'off',
  'low',
  'medium',
  'high',
])

/** 模型没有档位表时的 pi-ai 缺省：基础五档 */
const PI_DEFAULT_LEVELS: readonly ThinkingLevelName[] = ['off', 'minimal', 'low', 'medium', 'high']

/** 档位表里这一档的值：非空字符串 = 可用并发这个值；null = 不走这档；undefined = 没写 */
function declaredValue(map: ThinkingLevelMap, level: ThinkingLevelName): string | null | undefined {
  const value = map[level]
  if (typeof value === 'string') return value ? value : undefined
  return value === null ? null : undefined
}

/**
 * 该模型可选的档位，由低到高。没有档位表 = pi-ai 的缺省五档。
 * 目录里 off 是 null 的模型（MiniMax-M3.1-Flash 这类不能关闭思考的）不列「关」。
 */
export function supportedThinkingLevels(map: ThinkingLevelMap | undefined): ThinkingLevelName[] {
  if (!map) return [...PI_DEFAULT_LEVELS]
  return THINKING_LEVELS.filter((level) => {
    const value = declaredValue(map, level)
    if (value === null) return false
    if (value !== undefined) return true
    return DEFAULTED_WHEN_ABSENT.has(level)
  })
}

/**
 * 档位表 → dsh profile 的 `reasoningEfforts`。dsh 的规则是：写了值的档发那个值，
 * 没写的档钉成不支持，唯独 `off: null` 表示「可以关闭，关闭就是不带参数」。
 * 所以目录里的 null（含 off: null）一律不写；目录没写 off 才写 `off: null`。
 * 一个非 off 的档都声明不出来时返回 undefined，让 dsh 沿用已安装目录的能力
 * （声明了却只有 off，dsh 会以 `offers no level beyond "off"` 整条拒掉路由）。
 */
export function dshReasoningEfforts(
  map: ThinkingLevelMap | undefined,
): Record<string, string | null> | undefined {
  if (!map) return undefined
  const efforts: Record<string, string | null> = {}
  for (const level of THINKING_LEVELS) {
    const value = declaredValue(map, level)
    if (value === null) continue
    if (value !== undefined) {
      efforts[level] = value
    } else if (DEFAULTED_WHEN_ABSENT.has(level)) {
      efforts[level] = level === 'off' ? null : level
    }
  }
  if (!Object.keys(efforts).some((level) => level !== 'off')) return undefined
  return efforts
}

/**
 * 这一轮实际会发的档：所选档可用就用它；不可用时升到它之上最近的可用档
 * （「关」不可用就落到最低可用档），上面也没有就退到下面最近的。
 * 界面显示与发给 dsh 的值都从这里取，两处不会各说各话。
 */
export function effectiveThinkingLevel(selected: string, visible: readonly string[]): string {
  if (visible.includes(selected)) return selected
  const rank = (level: string) => (THINKING_LEVELS as readonly string[]).indexOf(level)
  const from = rank(selected)
  if (from < 0) return visible[0] ?? 'off'
  const above = visible.find((level) => rank(level) > from)
  if (above !== undefined) return above
  const below = [...visible].reverse().find((level) => rank(level) >= 0 && rank(level) < from)
  return below ?? visible[0] ?? 'off'
}

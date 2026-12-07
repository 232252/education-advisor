// =============================================================
// current-model — 「当前模型」在渲染层的唯一取法
// dsh 的 agent-default-model(ai.getDshRoute)优先;没有时回落到旧设置
// (高质量 / 低成本双槽位已经不在界面上,只当回退)。对话店、模型页的「当前模型」卡、
// 批改模型卡三处都从这里取,显示的才是同一个模型。
// =============================================================

export interface ModelSelection {
  provider: string
  model: string
}

/** 旧设置里与模型有关的几项(结构类型,不把整个 settings 类型拖进来) */
export interface LegacyModelSettings {
  defaultProvider?: string
  defaultModel?: string
  highQualityModel?: string
  lowCostModel?: string
}

/**
 * 当前模型:dsh 路由优先,没有时 provider 回落到 默认 Provider、
 * model 按 默认模型 → 高质量模型 → 低成本模型 回落。
 */
export function pickCurrentModel(
  route: { provider?: string; model?: string } | null | undefined,
  legacy?: LegacyModelSettings,
): ModelSelection {
  return {
    provider: route?.provider || legacy?.defaultProvider || '',
    model:
      route?.model ||
      legacy?.defaultModel ||
      legacy?.highQualityModel ||
      legacy?.lowCostModel ||
      '',
  }
}

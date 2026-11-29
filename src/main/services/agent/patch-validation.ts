// =============================================================
// Agent 配置「可改字段」的取值校验(updateAgent 的入参)
//
// batch273 从 agent-service.updateAgent 抽出,顺带改两件事:
//   - 先全部校验、再统一落地。此前逐字段「查一个改一个」:后面的字段校验失败时,前面的
//     已经改进内存 —— 界面提示保存失败,名字却变了;override 没落盘,重启又变回去。
//   - name / description / modelTier 原来不校验:空名、非文本、拼错的档位(high-quality)
//     直接写进配置;拼错的档位在选模型时悄悄当成省钱的档。
// 文案给教师看(界面把 error 原样弹出来);capabilities / mcpServers 两条沿用原文案。
// =============================================================

import type { AgentConfig } from '@shared/types'

export type AgentPatch = Partial<
  Pick<AgentConfig, 'name' | 'description' | 'modelTier' | 'capabilities' | 'mcpServers'>
>

const MODEL_TIERS: readonly AgentConfig['modelTier'][] = ['high_quality', 'low_cost']

/** 返回 null = 通过;否则是给教师看的原因。入参来自 IPC / WebUI,按 unknown 逐个核。 */
export function validateAgentPatch(patch: AgentPatch): string | null {
  const { name, description, modelTier, capabilities, mcpServers } = patch as unknown as Record<
    string,
    unknown
  >
  if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) {
    return '名称不能为空'
  }
  if (description !== undefined && typeof description !== 'string') {
    return '描述必须是文本'
  }
  if (modelTier !== undefined && !MODEL_TIERS.includes(modelTier as AgentConfig['modelTier'])) {
    return `模型档位只能是 ${MODEL_TIERS.join(' 或 ')}`
  }
  if (capabilities !== undefined) {
    // 必须是字符串数组,否则 getToolsByCapability 会崩
    if (!Array.isArray(capabilities)) return 'capabilities must be an array of strings'
    if (capabilities.some((c) => typeof c !== 'string')) {
      return 'capabilities must contain only strings'
    }
  }
  if (mcpServers !== undefined) {
    if (!Array.isArray(mcpServers)) return 'mcpServers must be an array of strings'
    if (mcpServers.some((s) => typeof s !== 'string')) {
      return 'mcpServers must contain only strings'
    }
  }
  return null
}

/** 校验通过之后要落地的那一份:名字去掉首尾空白,其余原样 */
export function normalizeAgentPatch(patch: AgentPatch): AgentPatch {
  return typeof patch.name === 'string' ? { ...patch, name: patch.name.trim() } : patch
}

// =============================================================
// 模型配置 slice — setModel / setModelContext / fetchModelInfo /
// initFromSettings / setThinkingLevel
// =============================================================

import { debugLog } from '@shared/debug'
import { pickCurrentModel } from '../../lib/current-model'
import { getAPI } from '../../lib/ipc-client'
import type { ChatGet, ChatSet, ChatState } from './types'

export function createModelSlice(
  set: ChatSet,
  get: ChatGet,
): Pick<
  ChatState,
  'setModel' | 'setModelContext' | 'fetchModelInfo' | 'initFromSettings' | 'setThinkingLevel'
> {
  return {
    setModel: (provider, model) => {
      set({
        currentProvider: provider,
        currentModel: model,
        currentModelReasoningLevels: null,
        // 手选计数 +1:initFromSettings 据此认出「await 期间用户手选过」
        _modelPickSeq: get()._modelPickSeq + 1,
      })
      // 异步拉模型的 contextWindow
      void get().fetchModelInfo(provider, model)
    },
    setModelContext: (contextWindow, maxOutput) =>
      set({ currentModelContext: contextWindow, currentModelMaxOutput: maxOutput }),
    /**
     * 进对话页时从 dsh 的当前模型 + settings 同步当前模型(provider + model)。
     * 每次进页面都同步:当前模型只有一份(agent-default-model),在模型页、网页端换了之后,
     * 这里的工具栏要跟着换。以前只在「店里还没有模型」时读一次,换模型要重启才生效。
     * 修复 Bug-1: chatStore 初始化时 currentProvider/currentModel 是空串,
     *              不主动拉, UI 永远显示"未设置"
     */
    initFromSettings: async () => {
      // 竞态守卫: await 期间用户可能已手选模型(setModel),迟到的设置不得覆盖手选
      // (与 fetchModelInfo 守卫同语义)。记下发起时的手选计数,回来时变了就是手选过。
      const pickSeq = get()._modelPickSeq
      try {
        const s = await getAPI().settings.get()
        // DSH 当前路由优先；接口缺失或失败时回落到 settings，不能把已选模型丢掉
        let route: { provider?: string; model?: string } | null | undefined
        try {
          route = await getAPI().ai.getDshRoute?.()
        } catch (err) {
          console.warn('[chatStore] getDshRoute failed, falling back to settings:', err)
        }
        // 与模型页的「当前模型」卡、批改模型卡同一条取法:三处显示的必须是同一个模型
        const next = pickCurrentModel(route, s.models)
        const { provider, model } = next
        const current = get()
        if ((provider || model) && current._modelPickSeq === pickSeq) {
          // 没变就不动状态:免得每次进页面都清掉档位、把模型信息重拉一遍
          if (provider !== current.currentProvider || model !== current.currentModel) {
            set({
              currentProvider: provider,
              currentModel: model,
              currentModelReasoningLevels: null,
            })
            if (provider && model) {
              void get().fetchModelInfo(provider, model)
            }
          }
        }
        // C-1 修复: 从 settings 恢复 thinkingLevel 到 UI
        // batch129: 启动窗口内用户已手选档位时不恢复 — 与模型 userPicked
        // 同语义;显式标记覆盖「手选值恰与初值相同」的值比较盲区。
        const thinkingLevel = s.chat?.thinkingLevel
        if (thinkingLevel && !get()._thinkingLevelPicked) {
          set({ thinkingLevel })
        }
      } catch (err) {
        console.warn('[chatStore] initFromSettings failed:', err)
      }
    },
    /**
     * 从主进程拉取指定模型的 contextWindow / maxOutput
     * 修复 Bug-1: 真正从用户 settings 透传,不在前端硬编码
     */
    fetchModelInfo: async (provider, model) => {
      if (!provider || !model) {
        debugLog('chat', `fetchModelInfo skipped: provider=${provider} model=${model}`)
        return
      }
      try {
        const models = await getAPI().ai.listModels(provider)
        debugLog(
          'chat',
          `fetchModelInfo: provider=${provider} model=${model} returned ${models.length} models:`,
          models.map((m) => `${m.id}@${m.contextWindow}`),
        )
        const found = models.find((m) => m.id === model)
        if (get().currentProvider !== provider || get().currentModel !== model) return
        if (found) {
          debugLog(
            'chat',
            `model matched: ${model} contextWindow=${found.contextWindow} maxOutput=${found.maxOutputTokens}`,
          )
          set({
            currentModelContext: found.contextWindow || 0,
            currentModelMaxOutput: found.maxOutputTokens || 0,
            currentModelReasoningLevels: found.reasoningLevels ?? null,
          })
        } else {
          console.warn(
            `[chatStore] model ${model} not found in listModels(${provider}); available:`,
            models.map((m) => m.id),
          )
        }
      } catch (err) {
        console.warn('[chatStore] fetchModelInfo failed:', err)
      }
    },
    setThinkingLevel: (level) => {
      set({ thinkingLevel: level, _thinkingLevelPicked: true })
    },
  }
}

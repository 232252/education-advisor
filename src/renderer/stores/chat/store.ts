// =============================================================
// Chat Store 主体 — 组合各 slice 创建 zustand store
// (create 主体自 chatStore.ts 原文件逐字搬移,行为零变化)
// =============================================================

import { create } from 'zustand'
import { createAgentBridgeSlice } from './agent-bridge-slice'
import {
  bindStreamDeltaTarget,
  flushStreamDeltas,
  queueStreamDelta,
  queueThinkingDelta,
} from './delta-batch'
import { createMessagesSlice } from './messages-slice'
import { createModelSlice } from './model-slice'
import { createSessionsSlice } from './sessions-slice'
import type { ChatState } from './types'

export const useChatStore = create<ChatState>((set, get) => {
  // F1 修复: 绑定 set,供 flushStreamDeltas 在切换/清空会话前 flush pending delta
  bindStreamDeltaTarget(set)
  return {
    messages: [],
    isStreaming: false,
    isThinking: false,
    streamingAgentId: null,
    streamSessionId: null,
    currentModel: '',
    currentProvider: '',
    currentModelContext: 0,
    currentModelMaxOutput: 0,
    currentModelReasoningLevels: null,
    thinkingLevel: 'off',
    _thinkingLevelPicked: false,
    _modelPickSeq: 0,
    lastUsage: null,
    lastCost: 0,
    lastModel: '',
    sessionId: 'default',
    historyLoaded: false,
    sessions: [],
    selectedAgentId: '',
    queuedInputs: [],

    appendStreamDelta: (delta) => queueStreamDelta(delta, set),
    appendThinkingDelta: (delta) => queueThinkingDelta(delta, set),
    flushDeltas: () => flushStreamDeltas(),

    ...createMessagesSlice(set, get),
    ...createAgentBridgeSlice(set, get),
    ...createModelSlice(set, get),
    ...createSessionsSlice(set, get),
  }
})

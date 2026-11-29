// =============================================================
// useConfirmAction — 「消息 + 确认回调」型确认对话框状态 hook
//
// 收口 Classes/Students/Scheduler/Skills 等页面各自手写的
// {open, message, onConfirm, variant?} 状态机(与 useConfirmDialog
// 的 payload 型不同构)。state 字段与旧 ConfirmState 逐一同名,
// 页面 JSX(setConfirmState/confirmState.*)零改动即可接入。
//
// batch257:onConfirm 允许返回 promise —— 异步的确认动作把它交回去,ConfirmDialog 在落定前
// 挡住重复确认(按住 Enter、连点两下)。交不回去(只 void 掉)的动作,确认框帮不上忙。
// =============================================================

import { useCallback, useState } from 'react'
import type { ConfirmCallback } from '../components/ConfirmDialog'

export interface ConfirmActionState {
  open: boolean
  message: string
  title?: string
  /** 异步的确认动作返回 promise:确认框在它落定前处于「处理中」,不再触发 */
  onConfirm: ConfirmCallback
  variant?: 'default' | 'danger'
}

export function useConfirmAction() {
  const [state, setState] = useState<ConfirmActionState>({
    open: false,
    message: '',
    onConfirm: () => {},
  })

  /** 打开确认框:message 为提示文案,onConfirm 为确认后执行的动作(异步的返回 promise) */
  const ask = useCallback(
    (
      message: string,
      onConfirm: ConfirmCallback,
      opts?: { title?: string; variant?: 'default' | 'danger' },
    ) => {
      setState({ open: true, message, onConfirm, ...opts })
    },
    [],
  )

  /** 仅关闭对话框(保留上一次 message/onConfirm,与旧 setConfirmState 局部更新语义一致) */
  const close = useCallback(() => {
    setState((prev) => ({ ...prev, open: false }))
  }, [])

  return { state, setState, ask, close }
}

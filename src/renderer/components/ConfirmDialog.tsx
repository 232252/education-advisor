// =============================================================
// ConfirmDialog — 自定义确认对话框组件
// 替代原生 window.confirm()，提供与应用一致的 UI 体验。
// 支持暗色模式、键盘操作（Enter 确认 / Escape 取消）。
//
// batch257 不可重入:
//   - onConfirm 返回 promise(动作是异步的:删除班级、删除定时任务……)时,落定前确认按钮转圈,
//     重复的 Enter / 点击不再触发 —— 以前每次 Enter 都再调一次 onConfirm,同一个动作被提交两次;
//     落定后框还开着可以再确认(失败的动作允许原地重试);
//   - 按住 Enter / Escape 的自动重复(keydown.repeat)不算新的按键;
//   - 回调经 ref 读最新的一份:父组件重渲染(行内箭头函数换了引用)不再重新订阅、不把焦点抢回
//     确认按钮(焦点在取消按钮上时被抢回去,Enter 就从「取消」变成「确认」)。
// =============================================================

import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { errText } from '../lib/ipc-client'
import { Button } from './Button'

/**
 * 确认回调。同步的动作什么都不返回;异步的动作返回 promise —— 对话框在它落定前处于「处理中」:
 * 确认按钮转圈,重复的 Enter / 点击不再触发。异步的确认动作请把 promise 交回来。
 */
export type ConfirmCallback = () => unknown

interface ConfirmDialogProps {
  /** 是否显示对话框 */
  open: boolean
  /** 对话框标题 */
  title?: string
  /** 对话框内容/消息 */
  message: string
  /** 确认按钮文字 */
  confirmText?: string
  /** 取消按钮文字 */
  cancelText?: string
  /** 确认按钮颜色变体：'danger' 为红色，默认为蓝色 */
  variant?: 'default' | 'danger'
  onConfirm: ConfirmCallback
  /** 取消回调 */
  onCancel: () => void
  /** 是否可取消(默认 true)。false 时隐藏取消按钮,Esc/遮罩不关闭 —
   * 用于"必须完成"的收尾引导(如备份恢复后重启,取消会让内存旧态覆盖恢复数据)。 */
  dismissible?: boolean
  /**
   * 可选的第三个按钮(如「同意，这次剩下的也交给你」，ADR 0023):单独一行,排在取消与确认前面。
   * 它是比「确认」更大的许可,所以打开时不聚焦它——必须是特意去点的。
   */
  extraActionText?: string
  /** 第三个按钮下的一行小字(说明范围);与 onExtraAction 同时传才出现 */
  extraActionHint?: string
  /** 第三个按钮的动作,与 extraActionText 同时传才出现这个按钮。返回 promise 时同样进入「处理中」。 */
  onExtraAction?: ConfirmCallback
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PromiseLike<unknown>).then === 'function'

export function ConfirmDialog({
  open,
  title,
  message,
  confirmText = t('common.confirm', '确认'),
  cancelText = t('common.cancel', '取消'),
  variant = 'default',
  onConfirm,
  onCancel,
  dismissible = true,
  extraActionText,
  extraActionHint,
  onExtraAction,
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const extraRef = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  // 每次打开算一段;上一段没落定的 promise 不得改这一段的状态
  const sessionRef = useRef(0)

  // 确认与第三个按钮共用一段「处理中」:框里的动作一次只做一个
  const runAction = (action: () => unknown, what: string): void => {
    if (busy) return
    const session = sessionRef.current
    const result = action()
    if (!isThenable(result)) return
    setBusy(true)
    const settle = () => {
      if (sessionRef.current === session) setBusy(false)
    }
    void Promise.resolve(result).then(settle, (err: unknown) => {
      settle()
      console.error(`[ConfirmDialog] ${what} rejected:`, errText(err))
    })
  }
  const confirm = (): void => runAction(onConfirm, 'onConfirm')
  const extra = (): void => runAction(() => onExtraAction?.(), 'onExtraAction')

  // 键盘事件经 ref 调最新的回调和最新的处理中状态
  const confirmRefLatest = useRef(confirm)
  confirmRefLatest.current = confirm
  const extraRefLatest = useRef(extra)
  extraRefLatest.current = extra
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  useEffect(() => {
    if (!open) return
    sessionRef.current += 1
    setBusy(false)
    const handleKey = (e: KeyboardEvent) => {
      // 按住不放的自动重复不算新的按键:每次重复都会再确认 / 再取消一遍
      if (e.repeat) return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (dismissible) onCancelRef.current()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const active = document.activeElement
        // 第三个按钮按原生语义:焦点在它上时 Enter 触发它自己(它不在自动聚焦里)
        if (active === extraRef.current) {
          extraRefLatest.current()
          return
        }
        // 防呆: 焦点在取消按钮时 Enter 应取消(原生语义),不全局劫持成
        // onConfirm(危险删除误确认);其余情况(含自动聚焦确认按钮)仍确认。
        if (dismissible && active instanceof HTMLButtonElement && active !== confirmRef.current) {
          onCancelRef.current()
          return
        }
        confirmRefLatest.current()
      }
    }
    document.addEventListener('keydown', handleKey)
    // 自动聚焦确认按钮(只在打开时做一次;父组件重渲染不抢焦点)
    confirmRef.current?.focus()
    return () => document.removeEventListener('keydown', handleKey)
  }, [open, dismissible])

  if (!open) return null

  const confirmVariant = variant === 'danger' ? 'danger' : 'primary'
  const showExtra = Boolean(extraActionText && onExtraAction)

  return (
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-[60]"
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        className="bg-white dark:bg-surface-elevated rounded-xl shadow-xl border border-gray-200/50 dark:border-white/[0.08] w-96 max-w-[90vw] p-5 animate-scale-in"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
      >
        {title && (
          <h2
            id="confirm-dialog-title"
            className="text-sm font-semibold mb-2 text-gray-900 dark:text-gray-100"
          >
            {title}
          </h2>
        )}
        <p
          id="confirm-dialog-message"
          className="text-sm text-gray-600 dark:text-gray-300 whitespace-pre-wrap leading-relaxed mb-5"
        >
          {message}
        </p>
        {showExtra && (
          <div className="mb-4">
            <Button
              ref={extraRef}
              variant="outline"
              size="sm"
              fullWidth
              loading={busy}
              onClick={extra}
            >
              {extraActionText}
            </Button>
            {extraActionHint && (
              <p className="mt-1.5 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">
                {extraActionHint}
              </p>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          {dismissible && (
            <Button variant="secondary" size="sm" onClick={onCancel}>
              {cancelText}
            </Button>
          )}
          <Button
            ref={confirmRef}
            variant={confirmVariant}
            size="sm"
            loading={busy}
            onClick={confirm}
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  )
}

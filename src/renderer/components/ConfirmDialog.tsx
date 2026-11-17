// =============================================================
// ConfirmDialog — 自定义确认对话框组件
// 替代原生 window.confirm()，提供与应用一致的 UI 体验。
// 支持暗色模式、键盘操作（Enter 确认 / Escape 取消）。
// =============================================================

import { useEffect, useRef } from 'react'
import { t } from '../i18n'
import { Button } from './Button'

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
  /** 确认回调 */
  onConfirm: () => void
  /** 取消回调 */
  onCancel: () => void
  /** 是否可取消(默认 true)。false 时隐藏取消按钮,Esc/遮罩不关闭 —
   * 用于"必须完成"的收尾引导(如备份恢复后重启,取消会让内存旧态覆盖恢复数据)。 */
  dismissible?: boolean
}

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
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)

  // 键盘事件：Enter 确认，Escape 取消
  useEffect(() => {
    if (!open) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (dismissible) onCancel()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        // 防呆: 焦点在取消按钮时 Enter 应取消(原生语义),不全局劫持成
        // onConfirm(危险删除误确认);其余情况(含自动聚焦确认按钮)仍确认。
        const active = document.activeElement
        if (dismissible && active instanceof HTMLButtonElement && active !== confirmRef.current) {
          onCancel()
          return
        }
        onConfirm()
      }
    }
    document.addEventListener('keydown', handleKey)
    // 自动聚焦确认按钮
    confirmRef.current?.focus()
    return () => document.removeEventListener('keydown', handleKey)
  }, [open, onConfirm, onCancel, dismissible])

  if (!open) return null

  const confirmVariant = variant === 'danger' ? 'danger' : 'primary'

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
        <div className="flex justify-end gap-2">
          {dismissible && (
            <Button variant="secondary" size="sm" onClick={onCancel}>
              {cancelText}
            </Button>
          )}
          <Button ref={confirmRef} variant={confirmVariant} size="sm" onClick={onConfirm}>
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  )
}

// =============================================================
// 对话页的委托提示（ADR 0023）—— 本次对话里哪些事不再逐次确认，以及「收回」
//
// 委托登记在主进程（按发起连接 + 会话号 + 确认类型），这里只负责显示与点按钮。
// 有委托才显示；换对话按新的会话号重新列出；教师在确认框上点了「这次剩下的也交给你」
// 之后（TeacherConfirmHost 广播）马上出现。
// =============================================================

import type { DelegableConfirmKind } from '@shared/api/teacher-confirm'
import { useCallback, useEffect, useState } from 'react'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { tr, useT } from '../../../i18n'
import { errText, getAPI } from '../../../lib/ipc-client'
import {
  notifyTeacherConfirmChanged,
  TEACHER_CONFIRM_CHANGED,
} from '../../../lib/teacher-confirm-events'

type Translate = (key: string, fallback?: string) => string

/** 每一类在提示里的说法（文案都走 t()，裸中文守卫按键面认引用） */
const KIND_LABELS: Record<DelegableConfirmKind, (t: Translate) => string> = {
  'lab-write': (t) => t('page.chat.delegation.kind.lab-write', '改实验室台账'),
  'settings-write': (t) => t('page.chat.delegation.kind.settings-write', '改应用设置'),
  'remote-control': (t) => t('page.chat.delegation.kind.remote-control', '操作远程访问'),
}

const DELEGABLE_KINDS = Object.keys(KIND_LABELS) as DelegableConfirmKind[]

function isKinds(value: unknown): value is DelegableConfirmKind[] {
  return Array.isArray(value) && value.every((kind) => (DELEGABLE_KINDS as string[]).includes(kind))
}

/**
 * 本连接在这个对话里已经交给 AI 的确认类型。
 * 列不出来（没有连接身份、通道失败、返回不对）一律当作没有委托：提示宁少不多。
 */
export function useTeacherDelegations(sessionId: string) {
  const [kinds, setKinds] = useState<DelegableConfirmKind[]>([])

  useEffect(() => {
    let alive = true
    setKinds([])
    if (!sessionId) {
      return () => {
        alive = false
      }
    }
    const refresh = async () => {
      let next: DelegableConfirmKind[] = []
      try {
        const res = await getAPI().teacherConfirm.listDelegations(sessionId)
        if (res?.success && isKinds(res.kinds)) next = res.kinds
      } catch {
        /* 列不出来当作没有委托 */
      }
      if (alive) setKinds(next)
    }
    const onChanged = () => {
      void refresh()
    }
    void refresh()
    window.addEventListener(TEACHER_CONFIRM_CHANGED, onChanged)
    return () => {
      alive = false
      window.removeEventListener(TEACHER_CONFIRM_CHANGED, onChanged)
    }
  }, [sessionId])

  /** 收回这个对话的委托；不带类型就全部收回 */
  const revoke = useCallback(
    async (kind?: DelegableConfirmKind) => {
      const api = getAPI().teacherConfirm
      try {
        // 不带类型就不传第二个参数（主进程按「全部收回」处理）
        if (kind === undefined) await api.revokeDelegation(sessionId)
        else await api.revokeDelegation(sessionId, kind)
      } catch (err) {
        // 提示还在，教师还能再点一次
        console.error('[DelegationNotice] revoke failed:', errText(err))
      }
      notifyTeacherConfirmChanged()
    },
    [sessionId],
  )

  return { kinds, revoke }
}

export function DelegationNotice({ sessionId }: { sessionId: string }) {
  const { t } = useT()
  const compact = useCompactLayout()
  const { kinds, revoke } = useTeacherDelegations(sessionId)
  if (kinds.length === 0) return null

  const separator = t('page.chat.delegation.listSeparator', '、')
  const items = kinds.map((kind) => KIND_LABELS[kind](t)).join(separator)

  return (
    <div
      data-testid="chat-delegation-notice"
      role="status"
      className={`${compact ? 'px-3 py-2' : 'px-6 py-2'} flex items-start gap-3 border-b border-amber-200/70 dark:border-amber-400/20 bg-amber-50 dark:bg-amber-400/[0.08] min-w-0`}
    >
      <p className="flex-1 min-w-0 text-xs leading-relaxed text-amber-800 dark:text-amber-200 break-words">
        {tr('page.chat.delegation.notice', { items }, '本次对话里，AI {items}不再逐次确认')}
      </p>
      <button
        type="button"
        onClick={() => void revoke()}
        className="ea-btn shrink-0 px-2.5 text-xs font-medium rounded-lg text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-400/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        {t('page.chat.delegation.revoke', '收回')}
      </button>
    </div>
  )
}

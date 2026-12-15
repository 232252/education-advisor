// =============================================================
// DoneStep — 引导向导完成页
// 展示配置摘要(班级/学生/Agent)并提供「开始使用」入口。
// =============================================================

import type { LucideIcon } from 'lucide-react'
import { AlertTriangle, Bot, CheckCircle2, School, UserPlus } from 'lucide-react'
import { type RefObject, useEffect, useState } from 'react'
import { useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { arrayOrThrow } from '../../../lib/ipc-envelope'

/**
 * 列服务商的调用多久没回, 就先按「没配置」画提醒卡。
 * 2026-12-15 起这次调用会等运行组件解压完(首次启动: SSD + 内存盘约 10 秒, 机械盘加杀毒更久)。
 * 向导只在全新的数据上出现, 等待期间几乎总是「没配置」;走得快的新用户点了「开始使用」,
 * 配置模型的入口就错过了。结果回来再按真实结果纠正。
 */
export const DONE_MODEL_CHECK_OPTIMISTIC_MS = 1500

/** 完成页摘要数据 */
export interface OnboardingSummary {
  className: string | null
  studentsAdded: number
  studentsFailed: number
  agentsEnabled: number
}

interface DoneStepProps {
  summary: OnboardingSummary
  /** 开始使用 → 标记完成并跳转仪表盘 */
  onFinish: () => void
  /** R2+ 审计修复: 尚未配置模型时跳转模型页(否则进 Chat 必撞无模型错误) */
  onGoModels: () => void
  /** 主按钮 ref — 弹层内接管键盘焦点(替代 autoFocus) */
  primaryBtnRef: RefObject<HTMLButtonElement | null>
}

export function DoneStep({ summary, onFinish, onGoModels, primaryBtnRef }: DoneStepProps) {
  const { t } = useT()
  // R2+ 审计: 向导从不含模型配置步骤,新用户完成后的第一件事就是撞"无模型"错误。
  // 完成页检查任一 provider 是否已配 key,未配则给一张显眼的引导卡。
  const [hasModel, setHasModel] = useState<boolean | null>(null)
  useEffect(() => {
    let cancelled = false
    // 清单迟迟不回(首次启动在解压运行组件): 先按「没配置」画, 结果回来再纠正
    const optimistic = setTimeout(() => {
      if (!cancelled) setHasModel((current) => current ?? false)
    }, DONE_MODEL_CHECK_OPTIMISTIC_MS)
    arrayOrThrow(getAPI().ai.listProviders(), 'onboarding.done')
      .then((providers) => {
        if (cancelled) return
        setHasModel(providers.some((p) => p.hasApiKey))
      })
      .catch(() => {
        // 查不出来不等于配好了: 卡留在乐观兜底决定的状态上(到点先画), 不撤
      })
    return () => {
      cancelled = true
      clearTimeout(optimistic)
    }
  }, [])
  return (
    <div className="text-center py-4">
      <div className="flex items-center justify-center w-14 h-14 rounded-full bg-green-100 dark:bg-green-500/15 text-green-600 dark:text-green-400 mx-auto mb-4">
        <CheckCircle2 size={28} />
      </div>
      <h2 className="text-lg font-bold text-gray-900 dark:text-white mb-1.5">
        {t('onboarding.done.title', '配置完成!')}
      </h2>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-5">
        {t('onboarding.done.desc', '一切就绪,现在可以开始使用 Education Advisor 了。')}
      </p>
      <div className="rounded-xl border border-gray-200/70 dark:border-white/[0.06] bg-gray-50/60 dark:bg-white/[0.03] p-4 space-y-1.5 text-left mb-5">
        <SummaryRow
          icon={School}
          label={t('onboarding.summary.class', '已创建班级')}
          value={summary.className ?? t('onboarding.summary.none', '未配置')}
        />
        <SummaryRow
          icon={UserPlus}
          label={t('onboarding.summary.students', '已添加学生')}
          value={
            summary.studentsAdded > 0
              ? `${summary.studentsAdded} ${t('onboarding.summary.people', '名')}` +
                (summary.studentsFailed > 0
                  ? ` (${summary.studentsFailed} ${t('onboarding.summary.failed', '名失败')})`
                  : '')
              : t('onboarding.summary.none', '未配置')
          }
        />
        <SummaryRow
          icon={Bot}
          label={t('onboarding.summary.agents', '已启用 Agent')}
          value={
            summary.agentsEnabled > 0
              ? `${summary.agentsEnabled} ${t('onboarding.summary.units', '个')}`
              : t('onboarding.summary.none', '未配置')
          }
        />
      </div>
      {hasModel === false && (
        <div className="rounded-xl border border-amber-300/60 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 p-4 mb-5 text-left">
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 text-sm font-medium mb-1.5">
            <AlertTriangle size={16} />
            {t('onboarding.done.noModelTitle', '还没有配置 AI 模型')}
          </div>
          <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mb-3">
            {t('onboarding.done.noModelDesc')}
          </p>
          <button
            type="button"
            onClick={onGoModels}
            className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-medium transition-colors"
          >
            {t('onboarding.done.goModels', '去配置模型')} →
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={onFinish}
        ref={primaryBtnRef}
        className="px-6 py-2 rounded-lg text-sm font-medium text-white bg-gradient-to-r from-blue-500 to-indigo-500 hover:from-blue-600 hover:to-indigo-600 shadow-md shadow-blue-500/20 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50"
      >
        {t('onboarding.done.start', '开始使用')}
      </button>
    </div>
  )
}

/** 完成页摘要行: 图标 + 标签 + 右对齐数值 */
function SummaryRow({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon
  label: string
  value: string
}) {
  return (
    <div className="flex items-center gap-2.5">
      <Icon size={14} className="text-gray-400 dark:text-gray-500 flex-shrink-0" />
      <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
      <span className="ml-auto text-xs font-semibold text-gray-800 dark:text-gray-200">
        {value}
      </span>
    </div>
  )
}

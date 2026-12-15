// =============================================================
// GettingStartedCard — 首页的「开始使用」卡
// 数据还是空的(没有班级 / 没配模型)时,告诉新用户下一步去哪:
//   导入学生名单 → 「学生」页;配置模型 → 「模型」页。做完哪项消哪项。
// 背景(2026-12-15, 214 真机):全新安装、跳过引导之后首页只剩一排 0,没有任何指引,
// 教师转述成「首页说什么什么表没有导入」。
// 班级数由仪表盘传进来(classList 本来就要加载);模型这边自己查一次清单——
// 首次启动时这次查询要等运行组件解压完,查回来之前不凭空说「没配」;
// 查失败当作没配(查不出来不等于配好了)。
// =============================================================

import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { t } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { arrayOrThrow } from '../../../lib/ipc-envelope'
import { btnStyle, cn } from '../../../lib/ui-utils'

export const GETTING_STARTED_DISMISSED_KEY = 'ea.getting-started.dismissed'

function readDismissed(): boolean {
  try {
    return localStorage.getItem(GETTING_STARTED_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

interface GettingStartedCardProps {
  /** 已加载的班级数;0 = 还没有班级 */
  classCount: number
  /** 变化时重查模型配置(仪表盘点「刷新」) */
  refreshKey?: number
}

export function GettingStartedCard({ classCount, refreshKey = 0 }: GettingStartedCardProps) {
  const navigate = useNavigate()
  const compact = useCompactLayout()
  const [hasModel, setHasModel] = useState<boolean | null>(null)
  const [dismissed, setDismissed] = useState(readDismissed)

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey 是外部触发器,变化即重查
  useEffect(() => {
    let cancelled = false
    arrayOrThrow(getAPI().ai.listProviders(), 'dashboard.getting-started')
      .then((providers) => {
        if (!cancelled) setHasModel(providers.some((p) => p.hasApiKey))
      })
      .catch(() => {
        if (!cancelled) setHasModel(false)
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  if (dismissed) return null
  const needRoster = classCount === 0
  const needModel = hasModel === false
  if (!needRoster && !needModel) return null

  const dismiss = () => {
    setDismissed(true)
    try {
      localStorage.setItem(GETTING_STARTED_DISMISSED_KEY, '1')
    } catch {
      /* 写不进去:这一次仍然收起 */
    }
  }
  const actionClass = cn(btnStyle('secondary'), 'shrink-0 whitespace-nowrap', compact && 'min-h-10')

  return (
    <section
      data-testid="getting-started"
      aria-label={t('page.dashboard.gettingStarted.title', '开始使用')}
      className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 dark:border-blue-500/20 dark:bg-blue-500/10"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-blue-900 dark:text-blue-200">
            {t('page.dashboard.gettingStarted.title', '开始使用')}
          </h2>
          <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
            {t('page.dashboard.gettingStarted.desc', '这两步做完，对话和批改就能用了。')}
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className={cn(
            btnStyle('ghost'),
            'shrink-0 whitespace-nowrap text-xs',
            compact && 'min-h-10',
          )}
        >
          {t('page.dashboard.gettingStarted.dismiss', '不再提示')}
        </button>
      </div>
      <ul className="mt-3 space-y-2">
        {needRoster && (
          <li className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 text-sm text-gray-700 dark:text-gray-300">
              {t('page.dashboard.gettingStarted.roster', '还没有学生名单')}
            </span>
            <button type="button" onClick={() => navigate('/students')} className={actionClass}>
              {t('page.dashboard.gettingStarted.goStudents', '去导入')}
            </button>
          </li>
        )}
        {needModel && (
          <li className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 text-sm text-gray-700 dark:text-gray-300">
              {t('page.dashboard.gettingStarted.model', '还没有配置模型')}
            </span>
            <button type="button" onClick={() => navigate('/models')} className={actionClass}>
              {t('page.dashboard.gettingStarted.goModels', '去配置')}
            </button>
          </li>
        )}
      </ul>
    </section>
  )
}

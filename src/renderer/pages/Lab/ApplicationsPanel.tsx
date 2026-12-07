// =============================================================
// ApplicationsPanel — 实验申请(待处理 / 已通过 / 已退回)+ 「分享申请页面」入口
// 申请来自一次性链接(申请人扫码填写要做的实验),经中继转交到本机。
// 变化经 lab:applications:changed 推送;桌面、局域网与手机上的教师端都能审批。
// =============================================================

import type { LabApplication, LabApplicationStatus } from '@shared/api/lab-applications'
import { Check, ClipboardList, Share2, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../components/Button'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { getAPI } from '../../lib/ipc-client'
import { cn } from '../../lib/ui-utils'
import { useWebUiCapability } from '../../lib/use-web-ui-capability'
import { toast } from '../../stores/toastStore'
import { ApplyShareDialog } from './ApplyShareDialog'

const TABS = ['pending', 'approved', 'rejected'] as const
type Tab = (typeof TABS)[number]

function statusLabel(
  status: LabApplicationStatus,
  t: (key: string, fallback: string) => string,
): string {
  return t(`page.lab.applications.status.${status}`, status)
}

function formatTime(iso: string): string {
  const time = new Date(iso)
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString()
}

export function ApplicationsPanel() {
  const { t } = useT()
  // 紧凑布局: 审批按钮带上文字; 列表高度由 globals.css 的 .ea-scroll-box 放开
  const compact = useCompactLayout()
  // 签发申请链接要经本机的远程访问 Agent:只有桌面端有 native-device 能力。
  const canShare = useWebUiCapability('native-device')
  const [applications, setApplications] = useState<LabApplication[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('pending')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState<LabApplication | null>(null)
  const [shareOpen, setShareOpen] = useState(false)

  const reload = useCallback(async () => {
    try {
      const result = await getAPI().lab.applications()
      if (!result.success) {
        throw new Error(result.error || t('page.lab.applications.loadFailed', '实验申请加载失败'))
      }
      setApplications(result.data ?? [])
      setError('')
    } catch (cause) {
      // 实验室已关闭或能力位缺失:只在面板里说明,不打断台账页其余部分
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoaded(true)
    }
  }, [t])

  useEffect(() => {
    void reload()
    // 申请人提交、别的端审批或删除后,列表自动跟上(事件经 Host WebSocket 扇出)
    const unsubscribe = getAPI().lab.onApplicationsChanged?.(() => void reload())
    return () => unsubscribe?.()
  }, [reload])

  const decide = useCallback(
    async (application: LabApplication, decision: 'approved' | 'rejected') => {
      if (busy) return
      setBusy(true)
      try {
        const result = await getAPI().lab.applicationDecide({
          id: application.id,
          decision,
          confirmed: true,
        })
        const decided = result.data
        if (!result.success || !decided) {
          throw new Error(result.error || t('page.lab.applications.decideFailed', '审批失败'))
        }
        toast.success(statusLabel(decided.status, t))
        setApplications((current) =>
          current.map((row) => (row.id === application.id ? decided : row)),
        )
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusy(false)
      }
    },
    [busy, t],
  )

  const remove = useCallback(async () => {
    if (!deleting || busy) return
    setBusy(true)
    try {
      const result = await getAPI().lab.applicationDelete({
        id: deleting.id,
        confirmed: true,
      })
      if (!result.success) {
        throw new Error(result.error || t('page.lab.applications.deleteFailed', '删除失败'))
      }
      setApplications((current) => current.filter((row) => row.id !== deleting.id))
      setDeleting(null)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [deleting, busy, t])

  const countOf = (status: LabApplicationStatus): number =>
    applications.filter((application) => application.status === status).length
  const visible = applications.filter((application) => application.status === tab)
  const pending = countOf('pending')

  return (
    <section className="space-y-3 rounded-2xl border border-gray-200/80 bg-white p-4 dark:border-white/[0.07] dark:bg-surface-tertiary">
      <div className="flex items-center gap-2">
        <ClipboardList className="h-4 w-4 text-violet-600 dark:text-violet-400" />
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {t('page.lab.applications.title', '实验申请')}
        </h2>
        {pending > 0 && (
          <span
            className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300"
            data-testid="lab-applications-pending-count"
          >
            {t('page.lab.applications.pendingCount', '{n} 条待处理').replace(
              '{n}',
              String(pending),
            )}
          </span>
        )}
        <div className="flex-1" />
        {canShare && (
          <Button
            variant="secondary"
            size="xs"
            icon={<Share2 className="h-3.5 w-3.5" />}
            onClick={() => setShareOpen(true)}
            data-testid="lab-apply-share"
          >
            {t('page.lab.apply.share', '分享申请页面')}
          </Button>
        )}
      </div>
      <p className="text-[11px] text-gray-400">
        {t(
          'page.lab.applications.hint',
          '把申请页面的二维码发给申请人,他们填好要做的实验后会出现在这里。',
        )}
      </p>

      {error ? (
        <p
          className="rounded-xl border border-dashed border-gray-200 px-3 py-5 text-center text-xs text-red-500 dark:border-white/10"
          data-testid="lab-applications-error"
        >
          {error}
        </p>
      ) : (
        <>
          <div
            className="flex gap-1 rounded-lg bg-gray-50 p-1 text-[11px] dark:bg-white/[0.04]"
            role="tablist"
            aria-label={t('page.lab.applications.title', '实验申请')}
          >
            {TABS.map((status) => (
              <button
                key={status}
                type="button"
                role="tab"
                aria-selected={tab === status}
                onClick={() => setTab(status)}
                className={cn(
                  'flex-1 rounded-md px-2 py-1 transition-colors',
                  tab === status
                    ? 'bg-white font-medium text-gray-800 shadow-sm dark:bg-white/[0.08] dark:text-gray-100'
                    : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200',
                )}
                data-testid={`lab-applications-tab-${status}`}
              >
                {statusLabel(status, t)}
                {countOf(status) > 0 ? ` ${countOf(status)}` : ''}
              </button>
            ))}
          </div>

          {loaded && visible.length === 0 ? (
            <p className="rounded-xl border border-dashed border-gray-200 px-3 py-5 text-center text-xs text-gray-400 dark:border-white/10">
              {tab === 'pending'
                ? t('page.lab.applications.emptyPending', '还没有待处理的申请')
                : t('page.lab.applications.empty', '这里还没有申请')}
            </p>
          ) : (
            <ul
              className="ea-scroll-box max-h-72 space-y-1.5 overflow-auto"
              data-testid="lab-applications-list"
            >
              {visible.map((application) => {
                const experiments = [
                  ...application.experimentNames,
                  ...application.extraExperiments,
                ].join('、')
                return (
                  <li
                    key={application.id}
                    data-testid={`lab-application-${application.id}`}
                    className="rounded-lg border border-gray-100 px-2.5 py-2 text-xs dark:border-white/[0.06]"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-gray-700 dark:text-gray-200">
                            {application.applicantName}
                          </span>
                          {application.className && (
                            <span className="text-gray-400">{application.className}</span>
                          )}
                          {application.useTime && (
                            <span className="text-gray-400">· {application.useTime}</span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-300">
                          {experiments}
                        </p>
                        {application.contact && (
                          <p className="mt-0.5 text-[11px] text-gray-400">
                            {t('page.lab.applications.contact', '联系方式')}: {application.contact}
                          </p>
                        )}
                        {application.notes && (
                          <p className="mt-0.5 whitespace-pre-wrap text-[11px] text-gray-400">
                            {application.notes}
                          </p>
                        )}
                        <p className="mt-1 text-[11px] text-gray-400">
                          {t('page.lab.applications.submittedAt', '提交于')}{' '}
                          {formatTime(application.createdAt)}
                        </p>
                        {application.decidedAt && (
                          <p className="mt-0.5 text-[11px] text-gray-400">
                            {statusLabel(application.status, t)} ·{' '}
                            {formatTime(application.decidedAt)}
                            {application.decideNote ? ` · ${application.decideNote}` : ''}
                          </p>
                        )}
                      </div>
                      {application.status === 'pending' ? (
                        <div className={cn('flex flex-shrink-0 gap-1', compact && 'flex-col')}>
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={t('page.lab.applications.approve', '通过')}
                            disabled={busy}
                            onClick={() => void decide(application, 'approved')}
                            data-testid="lab-application-approve"
                          >
                            <Check className="h-3.5 w-3.5" />
                            {compact && t('page.lab.applications.approve', '通过')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={t('page.lab.applications.reject', '退回')}
                            disabled={busy}
                            onClick={() => void decide(application, 'rejected')}
                            data-testid="lab-application-reject"
                          >
                            <X className="h-3.5 w-3.5" />
                            {compact && t('page.lab.applications.reject', '退回')}
                          </Button>
                        </div>
                      ) : (
                        <span
                          className={cn(
                            'flex-shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                            application.status === 'approved'
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'bg-gray-500/10 text-gray-500',
                          )}
                        >
                          {statusLabel(application.status, t)}
                        </span>
                      )}
                      <Button
                        variant="ghost"
                        size="xs"
                        aria-label={t('common.delete', '删除')}
                        disabled={busy}
                        onClick={() => setDeleting(application)}
                        data-testid="lab-application-delete"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}

      <ConfirmDialog
        open={deleting !== null}
        title={t('page.lab.applications.deleteTitle', '删除申请')}
        message={t(
          'page.lab.applications.deleteConfirm',
          '确定删除 {name} 的这条申请吗?删除后无法恢复。',
        ).replace('{name}', deleting?.applicantName ?? '')}
        confirmText={t('common.delete', '删除')}
        variant="danger"
        onConfirm={remove}
        onCancel={() => {
          if (!busy) setDeleting(null)
        }}
      />
      {/* 只在打开时挂载:弹层用到路由跳转,平时不给页面添多余的订阅 */}
      {shareOpen && <ApplyShareDialog open onClose={() => setShareOpen(false)} />}
    </section>
  )
}

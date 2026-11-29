// =============================================================
// useDashboardActions — Dashboard 系统管理 & 诊断动作
// 职责：健康检查(doctor) / 数据验证(validate) / 事件重放(replay) /
// 导出 HTML 仪表盘的运行状态与 IPC 调用（toast 反馈）。
//
// batch258:失败要说原因 —— 以前四个 catch {} 把异常的原因丢掉,失败信封一律提示「未知错误」
// (只有导出认 stderr)。排名重放与导出补上在途标志:重放是基于全部事件日志的批量写,
// 确认框一关再点一次就并发两份。
// =============================================================

import type { EAADoctorData, EAAValidateData } from '@shared/types'
import { useCallback, useRef, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { errText, getAPI, getErrorMessage } from '../../../lib/ipc-client'
import { toast } from '../../../stores/toastStore'

export function useDashboardActions() {
  const { t } = useT()
  // 系统管理 & 诊断（仅本页使用的局部状态）
  const [doctorData, setDoctorData] = useState<EAADoctorData | null>(null)
  const [doctorRunning, setDoctorRunning] = useState(false)
  const [validateData, setValidateData] = useState<EAAValidateData | null>(null)
  const [validateRunning, setValidateRunning] = useState(false)
  const [replayRunning, setReplayRunning] = useState(false)
  const [exportRunning, setExportRunning] = useState(false)
  // 在途与否用 ref 判:回调闭包里的 state 是旧的,连点两下会两次都判成「没在跑」
  const replayInFlightRef = useRef(false)
  const exportInFlightRef = useRef(false)

  // 健康检查
  const runDoctor = useCallback(async () => {
    setDoctorRunning(true)
    try {
      const res = await getAPI().eaa.doctor()
      if (res.success && res.data) setDoctorData(res.data)
      else {
        toast.error(
          tr('page.dashboard.sysmgmt.doctor.runFailed', {
            error: getErrorMessage(res, t('error.unknown')),
          }),
        )
      }
    } catch (err) {
      toast.error(tr('page.dashboard.sysmgmt.doctor.runFailed', { error: errText(err) }))
    } finally {
      setDoctorRunning(false)
    }
  }, [t])

  // 数据验证
  const runValidate = useCallback(async () => {
    setValidateRunning(true)
    try {
      const res = await getAPI().eaa.validate()
      if (res.success && res.data) setValidateData(res.data)
      else {
        toast.error(
          tr('page.dashboard.sysmgmt.validate.runFailed', {
            error: getErrorMessage(res, t('error.unknown')),
          }),
        )
      }
    } catch (err) {
      toast.error(tr('page.dashboard.sysmgmt.validate.runFailed', { error: errText(err) }))
    } finally {
      setValidateRunning(false)
    }
  }, [t])

  // 事件重放（重建聚合数据）—— 批量写,在途时再调不发第二次
  const replayEvents = useCallback(async () => {
    if (replayInFlightRef.current) return
    replayInFlightRef.current = true
    setReplayRunning(true)
    try {
      const res = await getAPI().eaa.replay()
      if (res.success) toast.success(t('page.dashboard.sysmgmt.replay.success'))
      else {
        toast.error(
          tr('page.dashboard.sysmgmt.replay.failed', {
            error: getErrorMessage(res, t('error.unknown')),
          }),
        )
      }
    } catch (err) {
      toast.error(tr('page.dashboard.sysmgmt.replay.failed', { error: errText(err) }))
    } finally {
      replayInFlightRef.current = false
      setReplayRunning(false)
    }
  }, [t])

  // 导出 HTML 仪表盘 —— 与重放读写同一份聚合数据,同样不许并发
  const exportHtmlDashboard = useCallback(async () => {
    if (exportInFlightRef.current) return
    exportInFlightRef.current = true
    setExportRunning(true)
    try {
      const res = await getAPI().eaa.dashboard()
      if (res.success) {
        toast.success(
          res.data
            ? tr('dashboard.htmlGenerated', { path: res.data })
            : t('page.dashboard.sysmgmt.dashboard.success'),
        )
      } else {
        toast.error(
          tr('page.dashboard.sysmgmt.dashboard.failed', {
            error: getErrorMessage(res, t('error.unknown')),
          }),
        )
      }
    } catch (err) {
      toast.error(tr('page.dashboard.sysmgmt.dashboard.failed', { error: errText(err) }))
    } finally {
      exportInFlightRef.current = false
      setExportRunning(false)
    }
  }, [t])

  return {
    doctorData,
    doctorRunning,
    runDoctor,
    validateData,
    validateRunning,
    runValidate,
    replayEvents,
    replayRunning,
    exportHtmlDashboard,
    exportRunning,
  }
}

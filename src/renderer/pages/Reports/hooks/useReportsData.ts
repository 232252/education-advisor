// =============================================================
// useReportsData — 报告中心数据加载(列表 / 选中项 / 立即生成)
// R2-12: 产物目录 data_archive/agent_outputs 的消费端 — 此前周报
// 产得出但没有任何 UI 入口(renderer 全仓 grep agent_outputs = 0)
// =============================================================

import type { ReportEntry } from '@shared/types/reports'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useIpcQuery } from '../../../hooks/useIpcQuery'
import { tr } from '../../../i18n'
import { errText, getAPI } from '../../../lib/ipc-client'

// 稳定空数组引用,避免加载前/失败后每次渲染产生新引用
const EMPTY_ENTRIES: ReportEntry[] = []

/** 与 agents.yaml weekly-reporter cron 指令同口径的即时生成 prompt */
const GENERATE_PROMPT =
  '请根据本周操行数据生成班级周报(默认本周一到当前日期,对比上周同期),' +
  '按周报结构:概况/重点关注/事件分析/进步亮点/建议措施;' +
  '产物写入 data_archive/agent_outputs/ 目录,文件名 weekly_report_<日期>。'

export function useReportsData() {
  // batch257:两处失败各记各的,各自的成功只清自己的。以前一个 error 只设不清 —— 失败过一次就一直
  // 挂着(再生成成功了它还在,列表刷新成功也还在);而若让「一次加载成功」清全部,生成失败 5 秒后
  // 那次自动刷新成功又会把生成失败盖掉。对外仍合成一个 error,页面不用改。
  const [loadError, setLoadError] = useState<string | null>(null)
  const [generateError, setGenerateError] = useState<string | null>(null)
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [contentLoading, setContentLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  // onData 闭包用 ref 读最新选中项,fetchList 依赖收口为稳定引用
  const selectedNameRef = useRef(selectedName)
  selectedNameRef.current = selectedName
  // select 竞态令牌:快速 A→B 时 A 晚到响应不得覆盖 B 内容
  const selectReqRef = useRef(0)
  // 用户在紧凑布局里退回了列表 (见 closePreview)
  const browsingRef = useRef(false)
  // batch102: 延迟刷新定时器纳入清理 — 原裸 setTimeout 卸载后仍发 IPC
  // (P2-6 同型,useSchedulerData 已修对照)。
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
    },
    [],
  )

  // 列表加载收口至 useIpcQuery — 修复: 原实现 fetchList 从未在挂载时
  // 触发,首次进入报告中心列表恒为空,必须手点刷新
  const {
    data: entriesData,
    loading,
    reload: fetchList,
  } = useIpcQuery<ReportEntry[]>(
    async () => {
      const r = await getAPI().reports.list()
      if (!r.success) throw new Error(r.error ?? tr('reports.loadFailed', {}))
      return r.entries
    },
    {
      scope: 'Reports',
      // 失败即清空列表(与原实现一致)
      keepDataOnError: false,
      onError: (err) => setLoadError(errText(err)),
      onData: (list) => {
        setLoadError(null)
        // 默认选中最新一份;选中项被外部删除(不在列表)时重选首项 —
        // 原 `cur ?? list[0]` 对非空 cur 恒返回原值,永不重选,预览停留已删报告。
        // 紧凑布局下用户主动退回了列表 (browsing) 就不再替他选中, 直到再点开一份。
        if (
          list.length > 0 &&
          !browsingRef.current &&
          !list.some((e) => e.name === selectedNameRef.current)
        ) {
          setSelectedName(list[0]?.name ?? null)
        }
      },
    },
  )
  const entries = entriesData ?? EMPTY_ENTRIES

  const select = useCallback(async (name: string) => {
    browsingRef.current = false
    const reqId = ++selectReqRef.current
    setSelectedName(name)
    setContentLoading(true)
    try {
      const r = await getAPI().reports.read(name)
      // 竞态守卫:期间已切到其他报告 → 丢弃本次晚到响应
      if (reqId !== selectReqRef.current) return
      if (r.success && r.content !== undefined) {
        setContent(r.content)
      } else {
        setContent(tr('reports.readFailed', { err: r.error ?? tr('reports.unknownError', {}) }))
      }
    } catch (err) {
      if (reqId !== selectReqRef.current) return
      setContent(tr('reports.readError', { err: errText(err) }))
    } finally {
      if (reqId === selectReqRef.current) setContentLoading(false)
    }
  }, [])

  // 选中项变化时(列表加载完成)自动读取
  useEffect(() => {
    if (selectedName) void select(selectedName)
  }, [selectedName, select])

  /** 紧凑布局: 从预览退回列表。作废在途的读取, 并让列表刷新时不替用户重新选中。 */
  const closePreview = useCallback(() => {
    browsingRef.current = true
    selectReqRef.current++
    setSelectedName(null)
    setContentLoading(false)
  }, [])

  const generateNow = useCallback(async () => {
    // 开始新一次生成就清掉上一次的失败(进行中不挂着旧错);这次再失败会重新设
    setGenerateError(null)
    setGenerating(true)
    try {
      // fire-and-forget 与 manual run 一致;结果会写入产物目录,生成后刷新列表
      const r = await getAPI().agent.runManual('weekly-reporter', GENERATE_PROMPT, [])
      // 防呆: 前置校验失败(weekly-reporter 被删/停用)返回 {success:false}
      // 而非 reject,原只 catch 异常 → 无任何提示。
      if (r && typeof r === 'object' && 'success' in r && !r.success) {
        setGenerateError(r.message ?? tr('reports.generateFailed', {}))
      }
    } catch (err) {
      setGenerateError(errText(err))
    } finally {
      setGenerating(false)
      // agent 运行是异步的,稳定延迟后刷新一次列表(batch102: 受管+卸载清理)
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null
        void fetchList()
      }, 5000)
    }
  }, [fetchList])

  const downloadSelected = useCallback(async () => {
    const name = selectedNameRef.current
    if (!name || downloading) return
    setDownloadError(null)
    setDownloading(true)
    try {
      const r = await getAPI().reports.download(name)
      if (!r.success && !r.canceled) {
        setDownloadError(r.error ?? tr('reports.downloadFailed', {}))
      }
    } catch (err) {
      setDownloadError(errText(err))
    } finally {
      setDownloading(false)
    }
  }, [downloading])

  return {
    entries,
    loading,
    error: loadError ?? generateError ?? downloadError,
    selectedName,
    content,
    contentLoading,
    generating,
    downloading,
    select,
    closePreview,
    fetchList,
    generateNow,
    downloadSelected,
  }
}

// =============================================================
// 系统设置页面
//   - 7 个 Section 已抽出至 ./sections/ 目录:
//       General / Chat / Mcp / Feishu / Diagnostic / Log / About
//   - 共享 UI 原语(Section / SettingRow / ToggleSwitch / SecretInput / HintIcon)
//     已抽出至 ./components/ 目录
//   - 本文件保留: 状态(state/useReducer)+ 加载/保存/重置 handler +
//     ConfirmDialog 统一弹窗 + 头部标题/语言切换/重置按钮
//   - mergeSettings: 深合并默认值,防止嵌套字段在后端迁移/升级后缺失导致白屏
// =============================================================

import { deepMergeSettings } from '@shared/deep-merge'
import type { UnifiedSettings } from '@shared/types'
import { useCallback, useEffect, useState } from 'react'
import DEFAULT_SETTINGS_JSON from '../../../../config/default-settings.json'
import { Button } from '../../components/Button'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { EmptyState } from '../../components/EmptyState'
import { PageHeader } from '../../components/PageHeader'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useConfirmDialog } from '../../hooks/useConfirmDialog'
import { useT } from '../../i18n'
import { setShowChatImages } from '../../lib/chat-image-pref'
import { hostErrorText } from '../../lib/host-error'
import { errText, getAPI } from '../../lib/ipc-client'
import { hasWebUiCapability, isWebUiRuntime } from '../../lib/runtime-env'
import { btnStyle, cn, INPUT_BASE } from '../../lib/ui-utils'
import { useLabSwitchStore } from '../../stores/labSwitchStore'
import { toast } from '../../stores/toastStore'
import {
  AboutSection,
  ChannelsSection,
  ChatSection,
  DataSection,
  DiagnosticSection,
  GeneralSection,
  LogSection,
  McpSection,
  MemorySection,
  WebUiSection,
} from './sections'

/**
 * 深合并:以后端 settings 覆盖默认 settings 的对应层,确保所有嵌套字段存在
 * (UI-1 修复;undefined 跳过/递归规则统一见 @shared/deep-merge,与主进程同源)。
 */
function mergeSettings(
  defaults: Partial<UnifiedSettings> | null | undefined,
  partial: Partial<UnifiedSettings> | null | undefined,
): UnifiedSettings {
  return deepMergeSettings(
    (defaults ?? {}) as Record<string, unknown>,
    (partial ?? {}) as Record<string, unknown>,
  ) as unknown as UnifiedSettings
}

// 完整默认 settings(从 config/default-settings.json 导入,作为缺字段兜底)
const DEFAULT_SETTINGS = DEFAULT_SETTINGS_JSON as unknown as UnifiedSettings

export function SettingsPage() {
  const { t, lang } = useT()
  const compact = useCompactLayout()
  const [settings, setSettings] = useState<UnifiedSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  // M4 修复: 记录加载失败原因,配合下方错误态渲染 + 重试按钮
  const [loadError, setLoadError] = useState<string | null>(null)
  const canManageSettings = !isWebUiRuntime() || hasWebUiCapability('host-admin')
  // Feishu/Log 的全部 UI 状态与清空日志确认框已下沉到各自 Section(2026-09-05)
  // 接入 useConfirmDialog: 独立 dialog 替代原先手写的
  // useState<'reset' | 'clearLogs' | null> 共用一个 ConfirmDialog 的判别联合模式
  const resetConfirm = useConfirmDialog<void>()

  const loadSettings = useCallback(async () => {
    try {
      setLoading(true)
      const s = await getAPI().settings.get()
      // UI-1 修复: 深合并默认值,防止嵌套字段(如 feishu.bitableSync / chat.compaction /
      // general.theme / mcp 等)在后端迁移/升级后缺失,导致 settings.feishu.bitableSync.enabled
      // 等嵌套访问触发 "Cannot read properties of undefined" 而白屏崩溃。
      const merged = mergeSettings(DEFAULT_SETTINGS, s as Partial<UnifiedSettings>)
      setSettings(merged)
      setShowChatImages(merged.chat?.showImages !== false)
      useLabSwitchStore.getState().setLabEnabled(merged.general?.labEnabled !== false)
      // M4 修复: 成功后清除错误态
      setLoadError(null)
    } catch (err) {
      console.error('[Settings] Failed to load:', err)
      // M4 修复: 记录失败原因供错误态展示(而非仅 toast 一闪而过)
      setLoadError(errText(err))
      toast.error(t('settings.load.failed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    loadSettings()
  }, [loadSettings])

  const handleSave = useCallback(
    async (path: string, value: unknown) => {
      try {
        setSaving(true)
        const result = await getAPI().settings.set(path, value)
        if (!result?.success) {
          toast.error(result?.error || `${t('settings.save.failed')}: ${path}`)
          return
        }
        setSettings((prev) => (prev ? deepSet(prev, path, value) : prev))
        if (path === 'chat.showImages') setShowChatImages(value !== false)
        // 实验室管理总开关:侧栏、快捷键、命令面板、插件页与 /lab 路由共用同一份值
        if (path === 'general.labEnabled') {
          useLabSwitchStore.getState().setLabEnabled(value !== false)
        }
      } catch (err) {
        console.error('[Settings] Failed to save:', err)
        toast.error(hostErrorText(err, t('settings.save.failed')))
      } finally {
        setSaving(false)
      }
    },
    [t],
  )

  const handleReset = useCallback(async () => {
    resetConfirm.open()
  }, [resetConfirm])

  const executeReset = useCallback(async () => {
    try {
      setSaving(true)
      const res = await getAPI().settings.reset()
      // 防呆: 主进程失败返回 {success:false} 而非 reject,原不查信封
      // 仍 toast"重置完成" → 假成功。
      if (res && typeof res === 'object' && 'success' in res && !res.success) {
        toast.error(t('settings.reset.failed'))
        return
      }
      await loadSettings()
      toast.success(t('settings.reset.done'))
    } catch (err) {
      console.error('[Settings] Failed to reset:', err)
      toast.error(t('settings.reset.failed'))
    } finally {
      setSaving(false)
    }
  }, [loadSettings, t])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-gray-500 dark:text-gray-400 text-sm">
        {t('common.loading')}
      </div>
    )
  }

  // M4 修复: 加载失败时显示错误态 + 重试按钮(此前永久停留"加载中"且无出口)
  if (!settings) {
    return (
      <div className="flex items-center justify-center h-full">
        <EmptyState
          title={t('settings.load.failed')}
          description={loadError ?? undefined}
          action={
            <Button variant="primary" size="sm" onClick={() => loadSettings()}>
              {t('common.retry', '重试')}
            </Button>
          }
        />
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto animate-fade-in">
      <PageHeader
        title={t('settings.title')}
        size="md"
        actions={
          <div className="flex items-center gap-3">
            <select
              value={lang}
              onChange={(e) => {
                const newLang = e.target.value as 'zh' | 'en'
                import('../../i18n')
                  .then((m) => m.setLang(newLang))
                  .catch((err) => console.error('[Settings] i18n switch failed:', err))
                // 同步到 settings，保持 i18n 和 settings.general.language 一致
                const settingsLang = newLang === 'zh' ? 'zh-CN' : 'en-US'
                handleSave('general.language', settingsLang)
              }}
              disabled={!canManageSettings}
              className={cn(INPUT_BASE, 'px-1.5 py-0.5 text-[10px]')}
              title="UI Language"
              aria-label={t('page.settings.langSwitchAria', '切换界面语言')}
            >
              <option value="zh">{t('settings.language.zh', '中文')}</option>
              <option value="en">EN</option>
            </select>
            <button
              type="button"
              onClick={handleReset}
              disabled={saving || !canManageSettings}
              aria-label={t('settings.reset')}
              className={cn(
                btnStyle('ghost'),
                'text-xs text-gray-500 dark:text-gray-400 hover:text-red-500 dark:hover:text-red-400 hover:border-red-500/50',
              )}
            >
              {t('settings.reset')}
            </button>
          </div>
        }
      />

      {/* 紧凑布局: 留白收窄; 各设置行由 SettingRow 自己改成上下堆叠 */}
      <div className={compact ? 'space-y-4 p-4' : 'p-6 space-y-5'}>
        {!canManageSettings && (
          <div
            role="note"
            className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200"
          >
            {t(
              'settings.remoteReadOnly',
              '当前教师账号为只读访问。设置、模型 Key、Cron、日志与备份管理需在本机浏览器打开「本地 Web 管理端」，或使用桌面应用。',
            )}
          </div>
        )}

        {/* 教师无 host-admin:禁用业务设置输入,避免逐个控件重写;host-only 区不挂载。 */}
        <fieldset disabled={!canManageSettings} className="min-w-0 space-y-5 border-0 p-0">
          <GeneralSection settings={settings} onSave={handleSave} />
          <ChannelsSection settings={settings} onSave={handleSave} />
          <ChatSection settings={settings} onSave={handleSave} />
          <McpSection settings={settings} onSave={handleSave} />
        </fieldset>

        {canManageSettings && (
          <>
            <WebUiSection settings={settings} onSave={handleSave} />
            <DiagnosticSection />
            <LogSection />
            <MemorySection />
            <DataSection settings={settings} onSave={handleSave} />
          </>
        )}

        {/* ===== 关于 ===== */}
        <AboutSection />

        <ConfirmDialog
          open={resetConfirm.isOpen}
          title={t('settings.reset')}
          message={t('settings.reset.confirm')}
          onConfirm={async () => {
            resetConfirm.close()
            await executeReset()
          }}
          onCancel={resetConfirm.close}
        />
      </div>
    </div>
  )
}

// 深路径设置工具:set({a:{b:{c:1}}}, 'a.b.c', 2) => {a:{b:{c:2}}}
function deepSet<T extends object>(obj: T, path: string, value: unknown): T {
  const keys = path.split('.')
  const result: Record<string, unknown> = { ...(obj as Record<string, unknown>) }
  let current: Record<string, unknown> = result
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]
    const next = (current[k] as Record<string, unknown>) ?? {}
    current[k] = { ...next }
    current = current[k] as Record<string, unknown>
  }
  current[keys[keys.length - 1]] = value
  return result as T
}

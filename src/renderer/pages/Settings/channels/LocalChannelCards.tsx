// 插件没有的本机渠道：MQTT、元宝、小艺、Mattermost。
// 飞书、企微、邮件这些登录留在 dsh-im，这里不再做第二套卡片。

import { resolveCatalogStatus } from '@shared/channel-catalog'
import { isDshImChannel } from '@shared/dsh-im-channels'
import type { ChannelInstanceInfo, ChannelStatusInfo, UnifiedSettings } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '../../../i18n'
import { getAPI } from '../../../lib/ipc-client'
import { isWebUiRuntime } from '../../../lib/runtime-env'
import { useWebUiCapability } from '../../../lib/use-web-ui-capability'
import { ChannelCard } from './ChannelCard'
import { ChannelCatalogPanel } from './ChannelCatalogPanel'
import { ChannelConfigPanel } from './ChannelConfigPanel'

interface LocalChannelCardsProps {
  settings: UnifiedSettings
  onSave: (path: string, value: unknown) => void
}

/** 表单逐字保存时的重拉去抖窗口（毫秒） */
const REFRESH_DEBOUNCE_MS = 250

export function isLocalConfigurableChannel(info: ChannelInstanceInfo): boolean {
  if (isDshImChannel(info.manifest.id)) return false
  // 目录状态单一规则：与「更多渠道」目录共用 resolveCatalogStatus，
  // 不在这里另立一套 comingSoon / later / unsupported 判定。
  return resolveCatalogStatus(info.manifest) === 'enabled'
}

export function LocalChannelCards({ settings, onSave }: LocalChannelCardsProps) {
  const { t } = useT()
  // allRows 是 channels:list 的全量(含 dsh-im 接管渠道与占位 manifest);
  // rows 是其中「本机可配置」的那部分,目录面板用 allRows。
  const [allRows, setAllRows] = useState<ChannelInstanceInfo[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  const [live, setLive] = useState<Record<string, ChannelStatusInfo>>({})
  const [expanded, setExpanded] = useState<string | null>(null)
  // channels:start/stop/test 是 host-admin；远程角色点下去只会被网关拒绝。
  const hostAdmin = useWebUiCapability('host-admin')
  const canManageHost = !isWebUiRuntime() || hostAdmin

  const refresh = useCallback(async () => {
    try {
      const list = await getAPI().channels.list()
      setAllRows(list)
      setLoadFailed(false)
    } catch {
      // 保留上一份 rows：一次刷新失败不该让整块卡片消失。
      // 但首次就失败时 allRows 仍为空——必须与「真的没有渠道」区分开，
      // 否则整块（含渠道目录）静默消失，用户无从知道是加载失败。
      setLoadFailed(true)
    }
  }, [])

  // 首次挂载立即拉一次。
  useEffect(() => {
    void refresh()
  }, [refresh])

  // 渠道设置保存后重拉：configured 来自 list()（manifest 必填项 + keystore），
  // 只靠 mount 时那一次会让扫码/保存后的「测试连接」一直禁用。
  // settings.channels 的引用在每次保存渠道字段后都会变（deepSet 沿路径重建对象），
  // 非渠道路径（feishu.* 等）不会触发。逐字保存去抖，避免每次按键都打一次 IPC。
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settingsSeen = useRef(false)
  useEffect(() => {
    // 读一次以建立依赖：settings.channels 的引用变化 = 刚有渠道字段保存成功
    // （deepSet 沿路径重建对象；非渠道路径如 feishu.* 不会重建它）。
    const channels = settings.channels
    if (!settingsSeen.current) {
      settingsSeen.current = true
      return
    }
    if (!channels) return
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      void refresh()
    }, REFRESH_DEBOUNCE_MS)
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current)
    }
  }, [refresh, settings.channels])

  useEffect(() => {
    const unsubscribe = getAPI().channels.onStatusUpdate((info) => {
      setLive((current) => ({ ...current, [info.channel]: info }))
    })
    return () => {
      unsubscribe()
    }
  }, [])

  if (allRows.length === 0) {
    // 真的没有渠道 → 整块不渲染；加载失败 → 给出可重试的提示，不静默消失。
    if (!loadFailed) return null
    return (
      <div className="mt-5">
        <p className="text-[11px] text-gray-400 dark:text-gray-500">
          {t('settings.channels.local.loadFailed', '渠道列表加载失败')}
        </p>
        <button
          type="button"
          onClick={() => void refresh()}
          data-testid="channel-list-retry"
          className="mt-1 text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
        >
          {t('settings.channels.local.retry', '重试')}
        </button>
      </div>
    )
  }

  const rows = allRows.filter(isLocalConfigurableChannel)
  const channelSettings = settings.channels as unknown as Record<string, Record<string, unknown>>

  return (
    <div className="mt-5">
      {rows.length > 0 && (
        <>
          <h4 className="text-[10px] uppercase tracking-widest font-semibold text-gray-400 dark:text-gray-500 mb-2">
            {t('settings.channels.local.title', '本机渠道')}
          </h4>
          <p className="text-[10px] text-gray-400 dark:text-gray-500 mb-2 leading-relaxed">
            {t(
              'settings.channels.local.intro',
              '聊天软件的登录在上面的 IM 插件里。这里只配置插件没有的渠道。',
            )}
          </p>
          <div className="grid grid-cols-1 gap-3">
            {rows.map((info) => (
              <ChannelCard
                key={info.manifest.id}
                info={info}
                liveStatus={live[info.manifest.id]}
                expanded={expanded === info.manifest.id}
                canManageHost={canManageHost}
                onToggleExpand={() =>
                  setExpanded((current) => (current === info.manifest.id ? null : info.manifest.id))
                }
                onSave={onSave}
                onRefresh={() => void refresh()}
              >
                <ChannelConfigPanel
                  info={info}
                  settings={{ channels: channelSettings }}
                  canManageHost={canManageHost}
                  onSave={onSave}
                  onRefresh={() => void refresh()}
                />
              </ChannelCard>
            ))}
          </div>
        </>
      )}
      <ChannelCatalogPanel
        channels={allRows}
        onConfigure={(id) => {
          setExpanded(id)
          // 目录在卡片列表下方：只展开还不够，必须把目标卡片滚进视野，
          // 否则用户点了「去配置」看不到任何变化。
          window.requestAnimationFrame(() => {
            document
              .querySelector(`[data-channel-card="${CSS.escape(id)}"]`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
          })
        }}
      />
    </div>
  )
}

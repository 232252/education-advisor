// =============================================================
// ChannelLimitationBanner — 渠道能力限制显著提示(不可仅靠 toast)
//
// 文案走 t(key, 内联兜底) 的正规接线:字典有就用字典,字典缺就用内联中文。
// 未登记的 key 一律不渲染 —— 早先 `default: return t(key, key)` 会把
// key 原文(如 channels.foo.limitation)直接显示给用户。
// 字典完整性由 tests/main/channels/domestic-limitation-copy.test.ts 守。
// =============================================================

import { AlertTriangle } from 'lucide-react'
import { useT } from '../../i18n'
import { cn } from '../../lib/ui-utils'

interface ChannelLimitationBannerProps {
  /** manifest.limitationBannerKey */
  bannerKey?: string
  className?: string
}

/**
 * 各频道能力限制文案(键即 bannerKey)。
 * 返回 null = 没有可显示的文案,调用方据此整体不渲染横幅。
 */
function limitationText(key: string, t: (key: string, fallback?: string) => string): string | null {
  switch (key) {
    case 'channels.qq.limitation':
      return t(
        'channels.qq.limitation',
        'QQ 群主动消息配额极严(约每月数条),被动回复窗口约 5 分钟。适合私聊问答;定时群播报请用飞书/钉钉/邮件。',
      )
    case 'channels.weixin.limitation':
      return t(
        'channels.weixin.limitation',
        '微信(个人 iLink)偏私聊;主动推送弱,需用户先发言取得会话令牌。不适合作为定时告警主通道。',
      )
    case 'channels.email.limitation':
      return t(
        'channels.email.limitation',
        'SMTP 发信 + IMAP IDLE/轮询收信已接入;IDLE 失败会自动降级轮询。建议专用通知邮箱。',
      )
    case 'channels.yuanbao.limitation':
      return t(
        'channels.yuanbao.limitation',
        '元宝为助手出站通道。可探活 sign-token;完整收发需 protobuf WS 编解码(尚未内置)。不适合班级群播报。',
      )
    case 'channels.xiaoyi.limitation':
      return t(
        'channels.xiaoyi.limitation',
        '小艺云 A2A 是平台回调你的 HTTP Agent,不是桌面主动连 IM;需后续 agent-server。非班级群通道。',
      )
    case 'channels.discord.limitation':
      return t(
        'channels.discord.limitation',
        '海外频道:需 Discord Bot Token 与 Message Content Intent;国内网络常需系统代理。',
      )
    case 'channels.telegram.limitation':
      return t(
        'channels.telegram.limitation',
        '海外频道:BotFather Token + 长轮询;可用 apiBase 反代。国内常需代理。',
      )
    case 'channels.slack.limitation':
      return t('channels.slack.limitation', '海外频道:需 Socket Mode(xoxb + xapp);国内常需代理。')
    case 'channels.matrix.limitation':
      return t(
        'channels.matrix.limitation',
        '海外/联邦:homeserver + access_token;Bot 须已加入目标房间。',
      )
    case 'channels.mattermost.limitation':
      return t(
        'channels.mattermost.limitation',
        '可自托管:服务器 URL + Bot Token。国内私有化友好。',
      )
    default:
      // 未登记的 key:不猜文案,也绝不把 key 原文当文案渲染。
      return null
  }
}

export function ChannelLimitationBanner({ bannerKey, className }: ChannelLimitationBannerProps) {
  const { t } = useT()
  if (!bannerKey) return null
  const text = limitationText(bannerKey, t)
  if (!text) return null

  return (
    <div
      role="note"
      data-testid="channel-limitation-banner"
      data-banner-key={bannerKey}
      className={cn(
        'flex gap-2 items-start rounded-lg border px-3 py-2 text-[11px] leading-relaxed',
        'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
        className,
      )}
    >
      <AlertTriangle
        size={14}
        className="flex-shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
      />
      <span>{text}</span>
    </div>
  )
}

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChannelManifest } from '../../../src/shared/types'
import { dingtalkManifest } from '../../../src/main/services/channels/adapters/dingtalk/manifest'
import { discordManifest } from '../../../src/main/services/channels/adapters/discord/manifest'
import { emailManifest } from '../../../src/main/services/channels/adapters/email/manifest'
import { feishuManifest } from '../../../src/main/services/channels/adapters/feishu/manifest'
import { matrixManifest } from '../../../src/main/services/channels/adapters/matrix/manifest'
import { mattermostManifest } from '../../../src/main/services/channels/adapters/mattermost/manifest'
import { mqttManifest } from '../../../src/main/services/channels/adapters/mqtt/manifest'
import { qqManifest } from '../../../src/main/services/channels/adapters/qq/manifest'
import { slackManifest } from '../../../src/main/services/channels/adapters/slack/manifest'
import { telegramManifest } from '../../../src/main/services/channels/adapters/telegram/manifest'
import { wecomManifest } from '../../../src/main/services/channels/adapters/wecom/manifest'
import { weixinManifest } from '../../../src/main/services/channels/adapters/weixin/manifest'
import { xiaoyiManifest } from '../../../src/main/services/channels/adapters/xiaoyi/manifest'
import { yuanbaoManifest } from '../../../src/main/services/channels/adapters/yuanbao/manifest'

const ALL_MANIFESTS: ChannelManifest[] = [
  dingtalkManifest,
  discordManifest,
  emailManifest,
  feishuManifest,
  matrixManifest,
  mattermostManifest,
  mqttManifest,
  qqManifest,
  slackManifest,
  telegramManifest,
  wecomManifest,
  weixinManifest,
  xiaoyiManifest,
  yuanbaoManifest,
]

function readDict(lang: 'zh' | 'en'): Record<string, string> {
  return JSON.parse(readFileSync(resolve(`src/renderer/i18n/${lang}.json`), 'utf8')) as Record<
    string,
    string
  >
}

describe('domestic limitation copy', () => {
  it('zh/en 字典含 QQ/微信限制文案', () => {
    const zh = readDict('zh')
    const en = readDict('en')
    expect(zh[qqManifest.limitationBannerKey!]).toMatch(/配额|主动/)
    expect(zh[weixinManifest.limitationBannerKey!]).toMatch(/私聊|主动/)
    expect(en[qqManifest.limitationBannerKey!].length).toBeGreaterThan(20)
    expect(en[weixinManifest.limitationBannerKey!].length).toBeGreaterThan(20)
  })

  // 横幅文案已改为「只读字典」:缺键时整体不渲染(旧实现会把 key 原文显示给用户)。
  // 因此每个声明了 limitationBannerKey 的 manifest 都必须在两本字典里有非空文案,
  // 否则该渠道的限制提示会静默消失。
  it('每个声明 limitationBannerKey 的 manifest 在 zh/en 都有非空文案', () => {
    const zh = readDict('zh')
    const en = readDict('en')
    const declared = ALL_MANIFESTS.filter((manifest) => manifest.limitationBannerKey)
    expect(declared.length).toBeGreaterThan(0)
    for (const manifest of declared) {
      const key = manifest.limitationBannerKey as string
      expect(zh[key], `zh 缺 ${key}`).toBeTruthy()
      expect(en[key], `en 缺 ${key}`).toBeTruthy()
    }
  })
})

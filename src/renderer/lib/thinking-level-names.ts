// =============================================================
// 思考档位的界面文案 — 对话工具栏与模型页「当前模型」卡共用一份
// =============================================================

import { useT } from '../i18n'

/** 档位名 → 界面上的文案；不认识的档位名原样返回 */
export function useThinkingLevelNames(): (level: string) => string {
  const { t } = useT()
  return (level: string) => {
    switch (level) {
      case 'off':
        return t('page.chat.toolbar.think.off', '关')
      case 'minimal':
        return t('page.chat.toolbar.think.minimal', '最少')
      case 'low':
        return t('page.chat.toolbar.think.low', '低')
      case 'medium':
        return t('page.chat.toolbar.think.medium', '中')
      case 'high':
        return t('page.chat.toolbar.think.high', '高')
      case 'xhigh':
        return t('page.chat.toolbar.think.xhigh', '最高')
      case 'max':
        return t('page.chat.toolbar.think.max', '极限')
      default:
        return level
    }
  }
}

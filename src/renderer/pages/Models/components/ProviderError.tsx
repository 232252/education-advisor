// =============================================================
// ProviderError — 「测试连接」失败的报错说人话
// 归类在 shared/provider-errors(纯函数);这里只管措辞与版式:
// 一句话中文 + 状态码 / 错误码 + 下一步,厂商的原文要点「详情」才展开。
// =============================================================

import { explainProviderError, type ProviderErrorKind } from '@shared/provider-errors'
import { useMemo, useState } from 'react'
import { tr, useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'

type Say = (key: string, fallback: string) => string

/** 每一类:一句话 + 下一步。兜底文案与 zh 字典逐字一致(字典是 en 的来源)。 */
function wording(kind: ProviderErrorKind, t: Say): { title: string; hint: string } {
  switch (kind) {
    case 'auth':
      return {
        title: t('page.models.errors.auth', 'API Key 无效或已过期'),
        hint: t('page.models.errors.authHint', '核对后重新填写；密钥只保存在这台电脑上。'),
      }
    case 'noKey':
      return {
        title: t('page.models.errors.noKey', '还没有填写 API Key'),
        hint: t('page.models.errors.noKeyHint', '在输入框里填上密钥再点「测试连接」。'),
      }
    case 'region':
      return {
        title: t('page.models.errors.region', '这家服务商不支持当前所在地区'),
        hint: t('page.models.errors.regionHint', '换一个在本地能直接使用的服务商。'),
      }
    case 'plan':
      return {
        title: t('page.models.errors.plan', '当前套餐没有开放这个模型'),
        hint: t('page.models.errors.planHint', '到服务商后台确认套餐，或换一个模型。'),
      }
    case 'quota':
      return {
        title: t('page.models.errors.quota', '账户额度不足或已欠费'),
        hint: t('page.models.errors.quotaHint', '到服务商后台充值或升级套餐。'),
      }
    case 'rateLimit':
      return {
        title: t('page.models.errors.rateLimit', '请求太频繁，被服务商限流了'),
        hint: t('page.models.errors.rateLimitHint', '稍等一会儿再试。'),
      }
    case 'notFound':
      return {
        title: t('page.models.errors.notFound', '服务商找不到这个模型'),
        hint: t('page.models.errors.notFoundHint', '模型可能已经下线或名称不对，换一个模型再试。'),
      }
    case 'thinking':
      return {
        title: t('page.models.errors.thinking', '这个模型必须开启思考，不能按「关闭」发送'),
        hint: t(
          'page.models.errors.thinkingHint',
          '在上方「当前模型」里把默认思考档位改成它支持的那一档。',
        ),
      }
    case 'badRequest':
      return {
        title: t('page.models.errors.badRequest', '服务商拒绝了这次请求（参数不合法）'),
        hint: t(
          'page.models.errors.badRequestHint',
          '展开详情看服务商的说明，多半是模型名称或地址不对。',
        ),
      }
    case 'server':
      return {
        title: t('page.models.errors.server', '服务商那边暂时出了故障'),
        hint: t('page.models.errors.serverHint', '稍等一会儿再试；一直不行就换一家服务商。'),
      }
    case 'network':
      return {
        title: t('page.models.errors.network', '连不上服务商'),
        hint: t('page.models.errors.networkHint', '检查网络、代理，或这家服务商的地址是否填对。'),
      }
    case 'noModel':
      return {
        title: t('page.models.errors.noModel', '这家服务商没有可以测试的模型'),
        hint: t('page.models.errors.noModelHint', '刷新模型列表，或换一家服务商。'),
      }
    case 'noRoute':
      return {
        title: t('page.models.errors.noRoute', 'dsh 里没有这条路由'),
        hint: t('page.models.errors.noRouteHint', '到本页底部的「高级」里检查路由映射。'),
      }
    case 'aborted':
      return {
        title: t('page.models.errors.aborted', '测试被中断了'),
        hint: t('page.models.errors.abortedHint', '再点一次「测试连接」。'),
      }
    default:
      return { title: t('page.models.errors.unknown', '连接失败'), hint: '' }
  }
}

/** 把报错原文拆开、归类再说人话。换了一条报错就重新归类,展开的详情收起。 */
export function ProviderError({ error }: { error: string }) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const facts = useMemo(() => explainProviderError(error), [error])
  const text = wording(facts.kind, t)
  // 归不出来的报错:厂商的说明本身就是全部信息,直接摆在第二行
  const secondLine = text.hint || facts.message
  return (
    <div className="text-xs text-red-700 dark:text-red-300" role="alert">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium">✗ {text.title}</span>
        {facts.status !== undefined && (
          <span className="rounded bg-red-500/10 px-1.5 py-0.5 font-mono">HTTP {facts.status}</span>
        )}
        {facts.code && (
          <span className="rounded bg-red-500/10 px-1.5 py-0.5 font-mono">
            {tr('page.models.errors.code', { code: facts.code }, '错误码 {code}')}
          </span>
        )}
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="underline decoration-dotted underline-offset-2 hover:text-red-800 dark:hover:text-red-200"
        >
          {open ? t('common.collapse', '收起') : t('page.models.errors.detail', '详情')}
        </button>
      </div>
      {secondLine && <div className="mt-0.5 text-gray-500 dark:text-gray-400">{secondLine}</div>}
      {open && (
        <pre
          className={cn(
            'mt-1 whitespace-pre-wrap break-all rounded bg-gray-100 p-2 font-mono text-[11px]',
            'text-gray-700 dark:bg-surface-tertiary dark:text-gray-300',
          )}
        >
          {facts.raw}
        </pre>
      )}
    </div>
  )
}

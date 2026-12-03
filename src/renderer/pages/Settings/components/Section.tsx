// =============================================================
// Section — 设置页分区容器(可折叠 + 锚点揭示)
// 标题栏可点击展开/收起,默认收起,避免一屏字段过多。
// 锚点揭示: 传 id 后,URL hash 命中 `#<id>` 时自动展开并滚动定位
// (连接中心面板等入口经 navigate('/settings#connection') 深链到此);
// anchorIds 是卡内子块的锚点,命中时同样展开本卡,但滚动到那个子块
// (手机图标经 navigate('/settings#remote') 落到远程访问块)。
// 经 useLocation 监听,路由切换(pushState 不触发 hashchange)也能命中。
// 其余未传 id 的 Section 行为零变化。
// =============================================================

import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useT } from '../../../i18n'
import { CARD_BASE } from '../../../lib/ui-utils'

export interface SectionProps {
  title: string
  children: React.ReactNode
  defaultOpen?: boolean
  /** 锚点 id: URL hash 为 #<id> 时自动展开 + 滚动定位 */
  id?: string
  /** 卡内子块的锚点 id:hash 命中时展开本卡并滚动到该子块(子块自己带同名 id) */
  anchorIds?: string[]
  /** 标题栏右侧的操作区,渲染在折叠按钮之外(按钮里不能再套按钮) */
  actions?: React.ReactNode
}

export function Section({
  title,
  children,
  defaultOpen = false,
  id,
  anchorIds,
  actions,
}: SectionProps) {
  const { t } = useT()
  const [open, setOpen] = useState(defaultOpen)
  const containerRef = useRef<HTMLDivElement>(null)
  const location = useLocation()
  // 调用方多半传内联数组;按内容拼成字符串当依赖,免得每次渲染都重新滚一遍。
  const anchorKey = anchorIds?.join('\n') ?? ''
  // location.key 也算依赖:人已经在 #<锚点> 的地址上时再点一次「带我去」,
  // hash 没变但路由 key 变了——这次导航同样要把卡片展开(哪怕他刚手动收起)。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 触发器式 effect，路由 key 变化即重新揭示
  useEffect(() => {
    if (!id || location.hash !== `#${id}`) return
    setOpen(true)
    // 等展开内容渲染出高度后再滚动(双 rAF + 兜底 timeout)
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }),
    )
    const timer = window.setTimeout(() => {
      containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 120)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [id, location.hash, location.key])

  // biome-ignore lint/correctness/useExhaustiveDependencies: 同上，路由 key 变化即重新揭示子块
  useEffect(() => {
    const target = location.hash.slice(1)
    if (!target || target === id || !anchorKey.split('\n').includes(target)) return
    setOpen(true)
    // 子块要等卡片展开后才在文档里;找不到就退回到整张卡。
    const scrollToTarget = () =>
      (document.getElementById(target) ?? containerRef.current)?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      })
    const raf = requestAnimationFrame(() => requestAnimationFrame(scrollToTarget))
    const timer = window.setTimeout(scrollToTarget, 120)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [id, location.hash, location.key, anchorKey])

  return (
    <div ref={containerRef} id={id} className={`${CARD_BASE} overflow-hidden scroll-mt-3`}>
      <div className="flex items-center border-b border-gray-200 dark:border-white/[0.06] bg-gray-50 dark:bg-surface-elevated/40">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center justify-between px-5 py-3.5 hover:bg-gray-100 dark:hover:bg-white/[0.04] transition-colors"
        >
          <h2 className="text-sm font-semibold text-gray-800 dark:text-gray-100">{title}</h2>
          <svg
            className={`w-4 h-4 flex-shrink-0 text-gray-400 dark:text-gray-500 transition-transform ${open ? 'rotate-180' : ''}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            role="img"
            aria-label={t('page.settings.section.iconAria', '图标')}
          >
            <title>{t('page.settings.section.iconAria', '图标')}</title>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
        {actions && <div className="flex flex-shrink-0 items-center gap-2 pr-4">{actions}</div>}
      </div>
      {open && <div className="divide-y divide-gray-200 dark:divide-gray-700/60">{children}</div>}
    </div>
  )
}

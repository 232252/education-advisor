// =============================================================
// SubHeading — Section 内部的分组小标题(单独一行,不包住下面的行)
// 一张设置卡分几块时用(本机 WebUI 卡 = 局域网访问 + 远程访问)。
// 自带锚点 id:配合 Section 的 anchorIds,深链能直接落到这一块。
// 不做成包裹层是为了让各设置行仍是 Section 的直接子节点——
// 行之间的分隔线由 Section 统一画,文件也不必整体缩进。
// =============================================================

export interface SubHeadingProps {
  /** 锚点 id:与 Section 的 anchorIds 对应,hash 命中时滚动到这里 */
  id?: string
  title: string
  description?: string
}

export function SubHeading({ id, title, description }: SubHeadingProps) {
  return (
    <div id={id} className="scroll-mt-3 px-5 pt-3.5 pb-2.5 bg-gray-50/70 dark:bg-white/[0.02]">
      <h3 className="text-xs font-semibold tracking-wide text-gray-500 dark:text-gray-400">
        {title}
      </h3>
      {description && (
        <p className="mt-0.5 text-[11px] leading-relaxed text-gray-400 dark:text-gray-500">
          {description}
        </p>
      )}
    </div>
  )
}

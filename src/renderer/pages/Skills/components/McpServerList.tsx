// =============================================================
// McpServerList — 左侧 MCP 服务器列表(添加/模板按钮 + 列表)
// 结构自 tabs/McpTab.tsx 逐字搬移
// =============================================================

import type { McpServerStatus } from '@shared/types'
import { Button } from '../../../components/Button'
import { useCompactLayout } from '../../../hooks/useCompactLayout'
import { useT } from '../../../i18n'
import { cn } from '../../../lib/ui-utils'

interface McpServerListProps {
  servers: McpServerStatus[]
  selectedId: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  onFromTemplate: () => void
}

export function McpServerList({
  servers,
  selectedId,
  onSelect,
  onAdd,
  onFromTemplate,
}: McpServerListProps) {
  const { t } = useT()
  // 紧凑布局: 列表占满整宽 (选中后列表让位, 详情整屏带返回); 行加高到手指点得中
  const compact = useCompactLayout()
  return (
    <div
      className={cn(
        'flex flex-col bg-gray-50/30 dark:bg-surface-tertiary/30',
        compact
          ? 'w-full min-w-0'
          : 'w-72 flex-shrink-0 border-r border-gray-200 dark:border-white/[0.06]',
      )}
      data-testid={compact ? 'mcp-list-pane' : undefined}
    >
      <div className="p-3 border-b border-gray-200 dark:border-white/[0.06] space-y-2">
        <Button variant="primary" size="md" className="w-full" onClick={onAdd}>
          + {t('page.mcp.add')}
        </Button>
        <button
          type="button"
          onClick={onFromTemplate}
          className={cn(
            'w-full px-3 text-sm rounded border border-gray-300 dark:border-white/[0.08] hover:bg-gray-100 dark:hover:bg-white/[0.06]',
            compact ? 'min-h-10 py-2' : 'py-1.5',
          )}
        >
          ⚡ {t('page.mcp.addFromTemplate')}
        </button>
      </div>
      <div className="flex-1 overflow-auto">
        {servers.length === 0 ? (
          // 左侧列表空时仅显示紧凑提示,完整空状态由右侧详情区展示(避免双份)
          <div className="px-3 py-4 text-center text-xs text-gray-400 dark:text-gray-500">
            {t('page.mcp.empty.title')}
          </div>
        ) : (
          <ul>
            {servers.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onSelect(s.id)}
                  className={cn(
                    'w-full text-left px-3 text-sm border-b border-gray-100 dark:border-white/[0.04] hover:bg-gray-100 dark:hover:bg-white/[0.04]',
                    compact ? 'py-3' : 'py-2',
                    selectedId === s.id && 'bg-blue-50 dark:bg-blue-900/20',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-block w-1.5 h-1.5 rounded-full ${
                        s.connected ? 'bg-green-500' : 'bg-gray-400'
                      }`}
                    />
                    <span className="truncate font-medium text-gray-900 dark:text-gray-100">
                      {s.name}
                    </span>
                  </div>
                  <div className="ml-3.5 text-xs text-gray-500 dark:text-gray-400">
                    {t(`page.mcp.transport.${s.transport}`)} ·{' '}
                    {s.connected
                      ? `${s.toolCount} ${t('page.mcp.tools')}`
                      : t('page.mcp.status.disconnected')}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

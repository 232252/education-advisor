import type { LabImportPreview } from '@shared/api/lab'
import { FileJson, Upload } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/Button'
import { useT } from '../../i18n'
import { pickFile } from '../../lib/dialog'

interface ImportPanelProps {
  preview: LabImportPreview | null
  /** 当前预览对应的文件名（由父组件持有，清除预览时一并清空） */
  fileName: string
  busy: boolean
  onPreview: (filePath: string, fileName: string) => Promise<LabImportPreview>
  onApply: () => Promise<void>
  onClear: () => void
}

export function ImportPanel({
  preview,
  fileName,
  busy,
  onPreview,
  onApply,
  onClear,
}: ImportPanelProps) {
  const { t } = useT()
  const [previewing, setPreviewing] = useState(false)
  const [error, setError] = useState('')

  return (
    <section className="rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary p-4 space-y-3">
      <div className="flex items-center gap-2">
        <FileJson className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {t('page.lab.import.title', 'JSON 台账导入')}
        </h2>
      </div>
      <p className="text-[11px] text-gray-400">
        {t('page.lab.import.hint', '先预览变更，再点击应用。预览不会写入台账。')}
      </p>
      <Button
        variant="secondary"
        size="sm"
        fullWidth
        icon={<Upload className="h-4 w-4" />}
        loading={previewing}
        disabled={busy}
        onClick={async () => {
          if (previewing) return
          setPreviewing(true)
          setError('')
          try {
            const selected = await pickFile({
              title: t('page.lab.import.pick', '选择实验室台账 JSON'),
              filters: [{ name: 'JSON', extensions: ['json'] }],
            })
            if (!selected) return
            onClear()
            const next = await onPreview(selected, selected.split(/[\\/]/).pop() || selected)
            // onPreview 的返回值由父组件保存；这里仅使用它维持明确的调用闭环。
            if (!next.plan?.planId) throw new Error(t('page.lab.import.invalid', '导入预览无效'))
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause))
          } finally {
            setPreviewing(false)
          }
        }}
      >
        {t('page.lab.import.preview', '选择文件并预览')}
      </Button>
      {error && (
        <div
          role="alert"
          className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
        >
          {error}
        </div>
      )}
      {preview ? (
        <div
          className="rounded-xl border border-cyan-200/70 dark:border-cyan-400/20 bg-cyan-50/40 dark:bg-cyan-400/[0.04] p-3 space-y-2"
          aria-live="polite"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p
                className="truncate text-xs font-medium text-gray-800 dark:text-gray-100"
                title={fileName}
              >
                {fileName || t('page.lab.import.plan', '导入计划')}
              </p>
              <p className="mt-0.5 text-[11px] text-gray-400">
                {t('page.lab.import.summary', '{n} 项变更 · 基于版本 {revision}')
                  .replace('{n}', String(preview.plan.operations.length))
                  .replace('{revision}', String(preview.plan.baseRevision))}
              </p>
            </div>
            <Button variant="ghost" size="xs" onClick={onClear} disabled={busy}>
              {t('page.lab.import.clear', '清除')}
            </Button>
          </div>
          <ul className="max-h-32 space-y-1 overflow-auto text-[11px] text-gray-500 dark:text-gray-400">
            {preview.plan.operations.slice(0, 30).map((operation) => (
              <li key={`${operation.entity}-${operation.id}`} className="flex gap-2">
                <span className="font-mono text-cyan-700 dark:text-cyan-400">{operation.op}</span>
                <span className="font-mono">{operation.entity}</span>
                <span className="truncate">{operation.id}</span>
              </li>
            ))}
          </ul>
          {preview.plan.operations.length > 30 && (
            <p className="text-[11px] text-gray-400">
              {t('page.lab.import.more', '另有 {n} 项').replace(
                '{n}',
                String(preview.plan.operations.length - 30),
              )}
            </p>
          )}
          <Button
            size="sm"
            fullWidth
            loading={busy}
            disabled={preview.plan.operations.length === 0}
            onClick={async () => {
              setError('')
              try {
                await onApply()
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause))
              }
            }}
          >
            {t('page.lab.import.apply', '应用导入')}
          </Button>
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-gray-200 dark:border-white/10 px-3 py-5 text-center text-xs text-gray-400">
          {t('page.lab.import.empty', '尚未预览导入内容')}
        </p>
      )}
    </section>
  )
}

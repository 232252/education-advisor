import type { LabExperiment, LabExperimentCheck } from '@shared/api/lab'
import { AlertTriangle, CheckCircle2, FlaskConical } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/Button'
import { useT } from '../../i18n'
import { INPUT_BASE } from '../../lib/ui-utils'

interface ExperimentPanelProps {
  experiments: LabExperiment[]
  busy: boolean
  onCheck: (id: string) => Promise<LabExperimentCheck>
}

export function ExperimentPanel({ experiments, busy, onCheck }: ExperimentPanelProps) {
  const { t } = useT()
  const [experimentId, setExperimentId] = useState(experiments[0]?.id ?? '')
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<LabExperimentCheck | null>(null)
  const [error, setError] = useState('')
  const selectedId = experiments.some((experiment) => experiment.id === experimentId)
    ? experimentId
    : (experiments[0]?.id ?? '')

  return (
    <section className="rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary p-4 space-y-3">
      <div className="flex items-center gap-2">
        <FlaskConical className="h-4 w-4 text-cyan-600 dark:text-cyan-400" />
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {t('page.lab.experiment.title', '实验与缺口核对')}
        </h2>
      </div>
      <p className="text-[11px] text-gray-400">
        {t('page.lab.experiment.hint', '选择实验，按名称与规格核对现有库存；不调用 AI 或仿真。')}
      </p>
      {experiments.length === 0 ? (
        <p className="rounded-xl bg-gray-50 dark:bg-white/[0.03] px-3 py-5 text-center text-xs text-gray-400">
          {t('page.lab.experiment.empty', '台账中还没有实验清单')}
        </p>
      ) : (
        <>
          <select
            className={INPUT_BASE}
            value={selectedId}
            aria-label={t('page.lab.experiment.select', '选择实验')}
            onChange={(event) => {
              setExperimentId(event.target.value)
              setResult(null)
              setError('')
            }}
            disabled={checking || busy}
          >
            {experiments.map((experiment) => (
              <option key={experiment.id} value={experiment.id}>
                {experiment.name}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            fullWidth
            loading={checking}
            disabled={!selectedId || busy}
            onClick={async () => {
              if (!selectedId || checking) return
              setChecking(true)
              setError('')
              setResult(null)
              try {
                setResult(await onCheck(selectedId))
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause))
              } finally {
                setChecking(false)
              }
            }}
          >
            {t('page.lab.experiment.check', '核对缺口')}
          </Button>
          {error && (
            <div
              role="alert"
              className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
            >
              {error}
            </div>
          )}
          {result && (
            <div className="space-y-2" aria-live="polite">
              <div
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium ${
                  result.ready
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                }`}
              >
                {result.ready ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  <AlertTriangle className="h-4 w-4" />
                )}
                {result.ready
                  ? t('page.lab.experiment.ready', '库存充足，可以开展实验')
                  : t('page.lab.experiment.shortages', '发现 {n} 项缺口').replace(
                      '{n}',
                      String(result.shortages.length),
                    )}
              </div>
              <ul className="space-y-1.5">
                {result.requirements.map((requirement) => (
                  <li
                    key={`${requirement.name}-${requirement.spec}`}
                    className="flex items-start justify-between gap-3 rounded-lg border border-gray-100 dark:border-white/[0.06] px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-gray-700 dark:text-gray-200">
                        {requirement.name}
                        {requirement.spec && (
                          <span className="ml-1 text-gray-400">{requirement.spec}</span>
                        )}
                      </p>
                      <p className="mt-0.5 text-[11px] text-gray-400">
                        {t(
                          'page.lab.experiment.requiredAvailable',
                          '需要 {required} / 现有 {available} {unit}',
                        )
                          .replace('{required}', String(requirement.required))
                          .replace('{available}', String(requirement.available))
                          .replace('{unit}', requirement.unit)}
                      </p>
                      {requirement.mixedUnits && (
                        <p className="mt-0.5 text-[11px] text-amber-600">
                          {t('page.lab.experiment.mixedUnits', '单位不一致，请人工复核')}
                        </p>
                      )}
                    </div>
                    <span
                      className={
                        requirement.missing > 0 || requirement.mixedUnits
                          ? 'shrink-0 font-medium text-amber-600'
                          : 'shrink-0 font-medium text-emerald-600'
                      }
                    >
                      {requirement.missing > 0
                        ? t('page.lab.experiment.missing', '缺 {n}').replace(
                            '{n}',
                            String(requirement.missing),
                          )
                        : requirement.mixedUnits
                          ? t('page.lab.experiment.review', '待复核')
                          : t('page.lab.experiment.enough', '齐备')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  )
}

import type { LabItem } from '@shared/api/lab'
import { useState } from 'react'
import { Button } from '../../components/Button'
import { useT } from '../../i18n'
import { INPUT_BASE } from '../../lib/ui-utils'

interface ItemFormProps {
  item?: LabItem
  busy: boolean
  onCancel: () => void
  onSubmit: (item: LabItem) => Promise<void>
}

export function ItemForm({ item, busy, onCancel, onSubmit }: ItemFormProps) {
  const { t } = useT()
  const [id] = useState(item?.id ?? `item-${crypto.randomUUID()}`)
  const [name, setName] = useState(item?.name ?? '')
  const [spec, setSpec] = useState(item?.spec ?? '')
  const [quantity, setQuantity] = useState(item ? String(item.quantity) : '1')
  const [unit, setUnit] = useState(item?.unit ?? t('page.lab.item.defaultUnit', '个'))
  const [status, setStatus] = useState(item?.status ?? 'ok')
  const [note, setNote] = useState(item?.note ?? '')
  const [error, setError] = useState('')

  return (
    <form
      className="rounded-xl border border-cyan-200/70 dark:border-cyan-400/20 bg-cyan-50/50 dark:bg-cyan-400/[0.04] p-4 space-y-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        setError('')
        const parsed = Number(quantity)
        if (!name.trim() || !unit.trim() || !Number.isFinite(parsed) || parsed < 0) {
          setError(t('page.lab.item.invalid', '请填写名称、单位和非负数量'))
          return
        }
        try {
          await onSubmit({
            id,
            name: name.trim(),
            spec: spec.trim(),
            quantity: parsed,
            unit: unit.trim(),
            status,
            note: note.trim(),
            standardRefs: item?.standardRefs ?? [],
          })
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {item ? t('page.lab.item.edit', '编辑器材') : t('page.lab.item.add', '新增器材')}
        </h4>
        <span className="text-[11px] text-gray-400 font-mono">{id}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>{t('page.lab.item.name', '名称')}</span>
          <input
            className={INPUT_BASE}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            disabled={busy}
            maxLength={200}
          />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>{t('page.lab.item.spec', '规格')}</span>
          <input
            className={INPUT_BASE}
            value={spec}
            onChange={(event) => setSpec(event.target.value)}
            disabled={busy}
            maxLength={500}
          />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>{t('page.lab.item.quantity', '数量')}</span>
          <input
            className={INPUT_BASE}
            type="number"
            min="0"
            step="any"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            required
            disabled={busy}
          />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>{t('page.lab.item.unit', '单位')}</span>
          <input
            className={INPUT_BASE}
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
            required
            disabled={busy}
            maxLength={30}
          />
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <span>{t('page.lab.item.status', '状态')}</span>
          <select
            className={INPUT_BASE}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            disabled={busy}
          >
            <option value="ok">{t('page.lab.item.ok', '可用')}</option>
            <option value="missing">{t('page.lab.item.missing', '缺失')}</option>
          </select>
        </label>
        <label className="text-xs text-gray-500 dark:text-gray-400 space-y-1 sm:col-span-2">
          <span>{t('page.lab.item.note', '备注')}</span>
          <input
            className={INPUT_BASE}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={busy}
            maxLength={1000}
          />
        </label>
      </div>
      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel} disabled={busy}>
          {t('common.cancel', '取消')}
        </Button>
        <Button type="submit" size="sm" loading={busy}>
          {t('common.save', '保存')}
        </Button>
      </div>
    </form>
  )
}

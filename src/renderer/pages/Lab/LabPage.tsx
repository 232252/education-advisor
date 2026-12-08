// =============================================================
// LabPilot / eaa-lab M1 宿主页
// 房间导航 → 柜体分层 → 器材维护；实验核对与 JSON 导入共用 typed api.lab。
// 不加载原型 HTML，不嵌入 PhET，也不提供假 AI 入口。
// =============================================================

import type {
  LabChangeSummary,
  LabData,
  LabExperimentCheck,
  LabImportApplyResult,
  LabImportPreview,
  LabItem,
} from '@shared/api/lab'
import { AlertTriangle, Beaker, MapPin, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/Button'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { PageHeader } from '../../components/PageHeader'
import { Sheet } from '../../components/Sheet'
import { PageSkeleton } from '../../components/Skeleton'
import { useCompactLayout } from '../../hooks/useCompactLayout'
import { useT } from '../../i18n'
import { saveAs } from '../../lib/dialog'
import { getAPI } from '../../lib/ipc-client'
import { cn, INPUT_BASE } from '../../lib/ui-utils'
import { toast } from '../../stores/toastStore'
import { ApplicationsPanel } from './ApplicationsPanel'
import { ExperimentPanel } from './ExperimentPanel'
import { GlobalSearchResults } from './GlobalSearchResults'
import { HistoryPanel } from './HistoryPanel'
import { ImportPanel } from './ImportPanel'
import { LabNavigator } from './LabNavigator'
import { UnitPanel } from './UnitPanel'

const EMPTY_DATA: LabData = {
  schemaVersion: 1,
  revision: 0,
  buildings: [],
  floors: [],
  rooms: [],
  units: [],
  experiments: [],
  sources: [],
  standardRefs: [],
  changes: [],
}

/** 历史列表条数上限：整条 changes 链会随使用增长，列表不需要全量 */
const HISTORY_LIMIT = 50

export function LabPage() {
  const { t } = useT()
  // 紧凑布局: 房间导航（楼栋 / 楼层 / 房间）收进「切换房间」抽屉, 搜索框常驻在页面顶部
  const compact = useCompactLayout()
  const [navigatorOpen, setNavigatorOpen] = useState(false)
  const [data, setData] = useState<LabData>(EMPTY_DATA)
  const [changes, setChanges] = useState<LabChangeSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  /** 台账文件还没创建(从没初始化过):按空状态引导初始化,不算加载失败 */
  const [ledgerMissing, setLedgerMissing] = useState(false)
  const [buildingId, setBuildingId] = useState('')
  const [floorId, setFloorId] = useState('')
  const [roomId, setRoomId] = useState('')
  const [unitId, setUnitId] = useState('')
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<LabItem | 'new' | null>(null)
  const [deletingItem, setDeletingItem] = useState<LabItem | null>(null)
  const [undoTarget, setUndoTarget] = useState<LabChangeSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [importPreview, setImportPreview] = useState<LabImportPreview | null>(null)
  const [importFileName, setImportFileName] = useState('')
  const requestSeq = useRef(0)
  const selectedUnitRef = useRef('')

  const reload = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    setError('')
    setLedgerMissing(false)
    try {
      // 历史走 lab:changes（只有元信息）；lab:get 的 changes 链在宿主侧已裁掉快照。
      // 历史拉取失败不影响主数据：包一层 async 兜住同步抛错（能力位缺失等）也算失败。
      const history = (async () => {
        try {
          return await getAPI().lab.changes({ limit: HISTORY_LIMIT })
        } catch {
          return null
        }
      })()
      const result = await getAPI().lab.get({ forceRefresh: true })
      // 从没初始化过不算加载失败（主进程标了 code）：按空状态引导初始化，不显示报错条。
      const missing = !result.success && result.code === 'ledger_missing'
      if (!result.success && !missing)
        throw new Error(result.error || t('page.lab.loadFailed', '实验室台账加载失败'))
      const historyResult = await history
      if (seq === requestSeq.current) {
        setData(result.data ?? EMPTY_DATA)
        setChanges(historyResult?.success ? (historyResult.data?.changes ?? []) : [])
        setLedgerMissing(missing)
      }
    } catch (cause) {
      if (seq === requestSeq.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [t])

  useEffect(() => {
    void reload()
  }, [reload])

  const floors = useMemo(
    () => data.floors.filter((floor) => floor.buildingId === buildingId),
    [data.floors, buildingId],
  )
  const rooms = useMemo(
    () => data.rooms.filter((room) => room.floorId === floorId),
    [data.rooms, floorId],
  )
  const selectedRoom = rooms.find((room) => room.id === roomId) ?? rooms[0]
  const roomUnits = useMemo(
    () => data.units.filter((unit) => unit.roomId === selectedRoom?.id),
    [data.units, selectedRoom?.id],
  )
  const selectedUnitId = roomUnits.some((unit) => unit.id === unitId)
    ? unitId
    : (roomUnits[0]?.id ?? '')
  const itemCount = roomUnits.reduce(
    (sum, unit) => sum + unit.layers.reduce((n, layer) => n + layer.items.length, 0),
    0,
  )

  useEffect(() => {
    setBuildingId((current) =>
      data.buildings.some((building) => building.id === current)
        ? current
        : (data.buildings[0]?.id ?? ''),
    )
  }, [data.buildings])

  useEffect(() => {
    setFloorId((current) =>
      floors.some((floor) => floor.id === current) ? current : (floors[0]?.id ?? ''),
    )
  }, [floors])

  useEffect(() => {
    setRoomId((current) =>
      rooms.some((room) => room.id === current) ? current : (rooms[0]?.id ?? ''),
    )
  }, [rooms])

  useEffect(() => {
    const nextUnitId = roomUnits.some((unit) => unit.id === unitId)
      ? unitId
      : (roomUnits[0]?.id ?? '')
    setUnitId(nextUnitId)
    // 首次选中柜体可能晚于用户点击“新增器材”的 effect 落定；只在真正换柜时关闭编辑器。
    if (selectedUnitRef.current && selectedUnitRef.current !== nextUnitId) setEditor(null)
    selectedUnitRef.current = nextUnitId
  }, [roomUnits, unitId])

  const saveItem = useCallback(
    async (item: LabItem) => {
      if (busy || !selectedUnitId) return
      setBusy(true)
      try {
        const result = await getAPI().lab.upsertItem({
          unitId: selectedUnitId,
          item,
          confirmed: true,
        })
        if (!result.success)
          throw new Error(result.error || t('page.lab.saveFailed', '器材保存失败'))
        toast.success(t('page.lab.saved', '器材已保存'))
        setEditor(null)
        await reload()
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        toast.error(message)
        throw cause
      } finally {
        setBusy(false)
      }
    },
    [busy, selectedUnitId, reload, t],
  )

  const deleteItem = useCallback(async () => {
    if (!deletingItem || busy || !selectedUnitId) return
    setBusy(true)
    try {
      const result = await getAPI().lab.itemDelete({
        unitId: selectedUnitId,
        itemId: deletingItem.id,
        confirmed: true,
      })
      if (!result.success)
        throw new Error(result.error || t('page.lab.deleteFailed', '器材删除失败'))
      toast.success(t('page.lab.deleted', '器材已删除'))
      setDeletingItem(null)
      await reload()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [deletingItem, busy, selectedUnitId, reload, t])

  const initializeLedger = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      const result = await getAPI().lab.init(true)
      if (!result.success)
        throw new Error(result.error || t('page.lab.init.failed', '台账初始化失败'))
      toast.success(t('page.lab.init.done', '实验室台账已初始化'))
      await reload()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [busy, reload, t])

  const checkExperiment = useCallback(
    async (experimentId: string): Promise<LabExperimentCheck> => {
      const result = await getAPI().lab.checkExperiment(experimentId)
      if (!result.success || !result.data) {
        throw new Error(result.error || t('page.lab.experiment.failed', '实验核对失败'))
      }
      return result.data
    },
    [t],
  )

  const previewImport = useCallback(
    async (filePath: string, fileName: string): Promise<LabImportPreview> => {
      if (busy) throw new Error(t('page.lab.busy', '正在处理，请稍候'))
      setBusy(true)
      try {
        const result = await getAPI().lab.importPreview(filePath)
        if (!result.success || !result.data) {
          throw new Error(result.error || t('page.lab.import.failed', '导入预览失败'))
        }
        setImportPreview(result.data)
        setImportFileName(fileName)
        return result.data
      } finally {
        setBusy(false)
      }
    },
    [busy, t],
  )

  const applyImport = useCallback(async () => {
    if (!importPreview || busy) return
    setBusy(true)
    try {
      const result = await getAPI().lab.importApply({ plan: importPreview.plan, confirmed: true })
      if (!result.success || !result.data) {
        throw new Error(result.error || t('page.lab.import.applyFailed', '导入应用失败'))
      }
      const applied = result.data as LabImportApplyResult
      toast.success(
        t('page.lab.import.applied', '已应用 {n} 项变更，台账版本 {revision}')
          .replace('{n}', String(applied.operations))
          .replace('{revision}', String(applied.revision)),
      )
      setImportPreview(null)
      setImportFileName('')
      await reload()
    } catch (cause) {
      // 失败必须让用户看见原因（原来只有 finally，错误被吞掉）
      toast.error(cause instanceof Error ? cause.message : String(cause))
      throw cause
    } finally {
      setBusy(false)
    }
  }, [importPreview, busy, reload, t])

  const clearImport = useCallback(() => {
    setImportPreview(null)
    setImportFileName('')
  }, [])

  const undoChange = useCallback(async () => {
    if (!undoTarget || busy) return
    setBusy(true)
    try {
      const result = await getAPI().lab.undo({ changeId: undoTarget.id, confirmed: true })
      if (!result.success) {
        throw new Error(result.error || t('page.lab.history.undoFailed', '撤销失败'))
      }
      toast.success(t('page.lab.history.undoDone', '已撤销该变更'))
      setUndoTarget(null)
      await reload()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [undoTarget, busy, reload, t])

  const exportLedger = useCallback(async () => {
    if (busy) return
    setBusy(true)
    try {
      // 桌面返回绝对路径；WebUI 返回受控下载引用（download:<ticket>），由 handler 写入并 finalize。
      const target = await saveAs({
        title: t('page.lab.history.exportTitle', '导出实验室台账'),
        defaultPath: 'lab-ledger.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (!target) return
      const result = await getAPI().lab.exportLedger({ targetPath: target, confirmed: true })
      if (!result.success) {
        throw new Error(result.error || t('page.lab.history.exportFailed', '导出失败'))
      }
      toast.success(t('page.lab.history.exportDone', '台账已导出'))
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [busy, t])

  if (loading && data.rooms.length === 0 && !error) return <PageSkeleton />

  return (
    <div className="h-full overflow-y-auto bg-canvas">
      <PageHeader
        title={t('page.lab.title', '实验室管理')}
        subtitle={
          compact ? undefined : t('page.lab.subtitle', '本地台账 · 器材维护 · 实验缺口核对')
        }
        actions={
          <>
            {compact && data.rooms.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                icon={<MapPin className="h-4 w-4 flex-shrink-0" />}
                onClick={() => setNavigatorOpen(true)}
                className="max-w-[60vw]"
                data-testid="lab-open-navigator"
                aria-label={t('page.lab.navigator.title', '切换房间')}
              >
                <span className="truncate">
                  {selectedRoom?.name ?? t('page.lab.navigator.title', '切换房间')}
                </span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void reload()}
              loading={loading}
              disabled={busy}
            >
              {t('common.refresh', '刷新')}
            </Button>
          </>
        }
      />
      <div className="mx-auto max-w-[1480px] space-y-4 p-4 sm:p-6">
        {compact && data.rooms.length > 0 && (
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              className={cn(INPUT_BASE, 'pl-9')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('page.lab.search.placeholder', '搜索房间、器材或规格')}
              aria-label={t('page.lab.search.placeholder', '搜索房间、器材或规格')}
              data-testid="lab-compact-search"
              type="search"
            />
          </label>
        )}
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-red-200 dark:border-red-400/20 bg-red-500/10 px-4 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2 text-xs text-red-600 dark:text-red-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {/* 报错里常带整条文件路径（一串断不开的长字符）：允许在串内折行，
                  否则它会把「重试」挤成一个字一行 */}
              <span className="break-words">{error}</span>
            </div>
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => void reload()}>
              {t('common.retry', '重试')}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
          <span className="font-medium text-gray-600 dark:text-gray-300">
            {selectedRoom?.name ?? t('page.lab.noRoom', '未选择房间')}
          </span>
          <span>·</span>
          <span>
            {t('page.lab.unitCount', '{n} 个柜体').replace('{n}', String(roomUnits.length))}
          </span>
          <span>·</span>
          <span>{t('page.lab.itemCount', '{n} 条器材').replace('{n}', String(itemCount))}</span>
          <span>·</span>
          <span>
            {t('page.lab.revision', '台账版本 {n}').replace('{n}', String(data.revision))}
          </span>
        </div>
        <div className="grid items-start gap-4 xl:grid-cols-[260px_minmax(0,1fr)_360px]">
          {error ? (
            // 加载失败：原因与「重试」在顶部报错条；这一格留空占位，中、右两列不左移
            <div aria-hidden="true" />
          ) : data.buildings.length > 0 && data.floors.length > 0 && data.rooms.length > 0 ? (
            // 紧凑布局下导航在抽屉里, 这一列不占位
            !compact && (
              <LabNavigator
                buildings={data.buildings}
                floors={floors}
                rooms={rooms}
                units={data.units}
                buildingId={buildingId}
                floorId={floorId}
                roomId={selectedRoom?.id ?? ''}
                search={search}
                onBuildingChange={setBuildingId}
                onFloorChange={setFloorId}
                onRoomChange={(id) => {
                  setRoomId(id)
                  setEditor(null)
                }}
                onSearchChange={setSearch}
              />
            )
          ) : (
            <section className="rounded-2xl border border-dashed border-gray-200 dark:border-white/10 bg-white dark:bg-surface-tertiary p-6 text-center">
              <Beaker className="mx-auto h-9 w-9 text-gray-300 dark:text-gray-600" />
              {/* 「还没初始化」与「已初始化但没有房间」都是空的,要分开引导:
                  后者再点初始化会被 CLI 拒绝(绝不覆盖已有台账) */}
              <h2 className="mt-3 text-sm font-semibold text-gray-700 dark:text-gray-200">
                {ledgerMissing
                  ? t('page.lab.uninitialized.title', '实验室台账还没初始化')
                  : t('page.lab.empty.title', '实验室台账还是空的')}
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-gray-400">
                {ledgerMissing
                  ? t(
                      'page.lab.uninitialized.hint',
                      '点下面的按钮，在这台电脑上新建一份空台账；之后用「JSON 台账导入」添加房间、柜体和实验清单。',
                    )
                  : t(
                      'page.lab.empty.hint',
                      '台账已经建好。在「JSON 台账导入」里选择文件，先预览变更，确认后再写入房间、柜体和实验清单。',
                    )}
              </p>
              {ledgerMissing && (
                <Button
                  className="mt-4"
                  size="sm"
                  onClick={() => void initializeLedger()}
                  loading={busy}
                  disabled={busy}
                >
                  {t('page.lab.empty.init', '初始化台账')}
                </Button>
              )}
            </section>
          )}
          {/* 第二列：跨房间命中 + 柜体面板。命中列表不依赖当前选中房间——
              台账为空或尚未选房间时也要能搜，所以容器恒渲染。 */}
          <div className="min-w-0 space-y-4">
            <GlobalSearchResults
              query={search}
              rooms={data.rooms}
              units={data.units}
              onJump={(roomId, unitId) => {
                const room = data.rooms.find((candidate) => candidate.id === roomId)
                const floor = data.floors.find((candidate) => candidate.id === room?.floorId)
                if (floor) setBuildingId(floor.buildingId)
                if (room) setFloorId(room.floorId)
                setRoomId(roomId)
                setUnitId(unitId)
                setEditor(null)
              }}
            />
            {selectedRoom ? (
              <UnitPanel
                units={roomUnits}
                selectedUnitId={selectedUnitId}
                editor={editor}
                search={search}
                busy={busy}
                onSelect={(id) => {
                  setUnitId(id)
                  setEditor(null)
                }}
                onAdd={() => setEditor('new')}
                onEdit={setEditor}
                onCancelEdit={() => setEditor(null)}
                onSave={saveItem}
                onDelete={setDeletingItem}
              />
            ) : (
              !error && (
                <section className="rounded-2xl border border-gray-200/80 dark:border-white/[0.07] bg-white dark:bg-surface-tertiary p-8 text-center text-sm text-gray-400">
                  {t('page.lab.rooms.empty', '当前楼层没有房间')}
                </section>
              )
            )}
          </div>
          <div className="space-y-4">
            <ApplicationsPanel />
            <ExperimentPanel experiments={data.experiments} busy={busy} onCheck={checkExperiment} />
            <HistoryPanel
              changes={changes}
              busy={busy}
              onUndo={setUndoTarget}
              onExport={() => void exportLedger()}
            />
            <ImportPanel
              preview={importPreview}
              fileName={importFileName}
              busy={busy}
              onPreview={previewImport}
              onApply={applyImport}
              onClear={clearImport}
            />
          </div>
        </div>
      </div>
      {compact && (
        <Sheet
          open={navigatorOpen}
          title={t('page.lab.navigator.title', '切换房间')}
          onClose={() => setNavigatorOpen(false)}
          testId="lab-navigator-sheet"
        >
          {data.buildings.length > 0 && data.floors.length > 0 && data.rooms.length > 0 ? (
            <LabNavigator
              inSheet
              buildings={data.buildings}
              floors={floors}
              rooms={rooms}
              units={data.units}
              buildingId={buildingId}
              floorId={floorId}
              roomId={selectedRoom?.id ?? ''}
              search={search}
              onBuildingChange={setBuildingId}
              onFloorChange={setFloorId}
              onRoomChange={(id) => {
                setRoomId(id)
                setEditor(null)
                setNavigatorOpen(false)
              }}
              onSearchChange={setSearch}
            />
          ) : (
            <p className="rounded-xl border border-dashed border-gray-200 px-3 py-5 text-center text-xs text-gray-400 dark:border-white/10">
              {t(
                'page.lab.empty.hint',
                '台账已经建好。在「JSON 台账导入」里选择文件，先预览变更，确认后再写入房间、柜体和实验清单。',
              )}
            </p>
          )}
        </Sheet>
      )}
      <ConfirmDialog
        open={deletingItem !== null}
        title={t('page.lab.delete.title', '删除器材')}
        message={t(
          'page.lab.delete.confirm',
          '确定删除“{name}”吗？此操作会记录到台账变更历史。',
        ).replace('{name}', deletingItem?.name ?? '')}
        confirmText={t('common.delete', '删除')}
        variant="danger"
        onConfirm={deleteItem}
        onCancel={() => {
          if (!busy) setDeletingItem(null)
        }}
      />
      <ConfirmDialog
        open={undoTarget !== null}
        title={t('page.lab.history.undo', '撤销')}
        message={t(
          'page.lab.history.undoConfirm',
          '确定撤销这次变更吗？台账会恢复到变更之前的状态，变更记录仍会保留。',
        )}
        confirmText={t('page.lab.history.undo', '撤销')}
        variant="danger"
        onConfirm={undoChange}
        onCancel={() => {
          if (!busy) setUndoTarget(null)
        }}
      />
    </div>
  )
}

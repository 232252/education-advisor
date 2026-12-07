import type { LabBuilding, LabFloor, LabRoom, LabUnit } from '@shared/api/lab'
import { Building2, Layers3, MapPin, Search } from 'lucide-react'
import { useT } from '../../i18n'
import { cn, INPUT_BASE } from '../../lib/ui-utils'

interface LabNavigatorProps {
  buildings: LabBuilding[]
  floors: LabFloor[]
  rooms: LabRoom[]
  units: LabUnit[]
  buildingId: string
  floorId: string
  roomId: string
  search: string
  onBuildingChange: (id: string) => void
  onFloorChange: (id: string) => void
  onRoomChange: (id: string) => void
  onSearchChange: (value: string) => void
  /**
   * 紧凑布局: 整个导航放进「切换房间」抽屉。抽屉里不重复放搜索框
   * （页面上另有一个常驻的), 楼层按钮加高到手指点得中。
   */
  inSheet?: boolean
}

export function LabNavigator({
  buildings,
  floors,
  rooms,
  units,
  buildingId,
  floorId,
  roomId,
  search,
  onBuildingChange,
  onFloorChange,
  onRoomChange,
  onSearchChange,
  inSheet = false,
}: LabNavigatorProps) {
  const { t } = useT()
  const query = search.trim().toLocaleLowerCase()
  const matchingRooms = rooms.filter((room) => {
    if (query) {
      const roomMatch = room.name.toLocaleLowerCase().includes(query)
      const roomUnits = units.filter((unit) => unit.roomId === room.id)
      const itemMatch = roomUnits.some((unit) =>
        unit.layers.some((layer) =>
          layer.items.some(
            (item) =>
              item.name.toLocaleLowerCase().includes(query) ||
              item.spec.toLocaleLowerCase().includes(query),
          ),
        ),
      )
      return roomMatch || itemMatch
    }
    return true
  })

  return (
    <aside
      className={cn(
        'space-y-4 bg-white dark:bg-surface-tertiary',
        inSheet ? '' : 'rounded-2xl border border-gray-200/80 dark:border-white/[0.07] p-4',
      )}
      data-testid={inSheet ? 'lab-navigator-body' : undefined}
    >
      <div>
        <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-gray-500 dark:text-gray-400">
          <Building2 className="h-3.5 w-3.5" />
          {t('page.lab.building', '楼栋')}
        </label>
        <select
          className={INPUT_BASE}
          value={buildingId}
          onChange={(event) => onBuildingChange(event.target.value)}
          aria-label={t('page.lab.building', '楼栋')}
        >
          {buildings.map((building) => (
            <option key={building.id} value={building.id}>
              {building.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-gray-500 dark:text-gray-400">
          <Layers3 className="h-3.5 w-3.5" />
          {t('page.lab.floor', '楼层')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[...floors]
            .sort((a, b) => a.order - b.order)
            .map((floor) => (
              <button
                key={floor.id}
                type="button"
                className={cn(
                  'rounded-lg border px-2.5 text-xs transition-colors',
                  inSheet ? 'min-h-9 py-1.5' : 'py-1.5',
                  floor.id === floorId
                    ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                    : 'border-gray-200 dark:border-white/10 text-gray-500 hover:bg-gray-50 dark:hover:bg-white/[0.04]',
                )}
                onClick={() => onFloorChange(floor.id)}
              >
                {floor.name}
              </button>
            ))}
        </div>
      </div>
      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-gray-500 dark:text-gray-400">
          <MapPin className="h-3.5 w-3.5" />
          {t('page.lab.room', '房间')}
        </div>
        <div className="space-y-1.5">
          {matchingRooms.map((room) => {
            const roomUnits = units.filter((unit) => unit.roomId === room.id)
            return (
              <button
                key={room.id}
                type="button"
                onClick={() => onRoomChange(room.id)}
                className={cn(
                  'w-full rounded-xl border px-3 py-2.5 text-left transition-colors',
                  room.id === roomId
                    ? 'border-cyan-500/50 bg-gradient-to-r from-cyan-500/10 to-blue-500/10'
                    : 'border-gray-200/80 dark:border-white/[0.06] hover:bg-gray-50 dark:hover:bg-white/[0.03]',
                )}
              >
                <span className="block text-sm font-medium text-gray-800 dark:text-gray-100">
                  {room.name}
                </span>
                <span className="mt-0.5 block text-[11px] text-gray-400">
                  {t('page.lab.unitCount', '{n} 个柜体').replace('{n}', String(roomUnits.length))}
                </span>
              </button>
            )
          })}
          {matchingRooms.length === 0 && (
            <p className="rounded-lg bg-gray-50 dark:bg-white/[0.03] px-3 py-4 text-xs text-gray-400">
              {t('page.lab.search.noRooms', '没有匹配的房间或器材')}
            </p>
          )}
        </div>
      </div>
      {!inSheet && (
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            className={cn(INPUT_BASE, 'pl-9')}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={t('page.lab.search.placeholder', '搜索房间、器材或规格')}
            aria-label={t('page.lab.search.placeholder', '搜索房间、器材或规格')}
          />
        </label>
      )}
    </aside>
  )
}

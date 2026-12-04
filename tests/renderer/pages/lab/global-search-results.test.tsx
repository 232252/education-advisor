// =============================================================
// GlobalSearchResults — 跨房间 / 跨柜体器材命中
// =============================================================

import type { LabRoom, LabUnit } from '@shared/api/lab'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GlobalSearchResults } from '../../../../src/renderer/pages/Lab/GlobalSearchResults'

function unit(id: string, roomId: string, items: Array<{ name: string; spec?: string }>): LabUnit {
  return {
    id,
    roomId,
    code: `${id}-code`,
    name: `${id}-name`,
    category: '化学',
    kind: 'cabinet',
    x: 0,
    y: 0,
    width: 1,
    depth: 1,
    height: 1,
    layers: [
      {
        id: `${id}-layer`,
        name: '第一层',
        order: 1,
        items: items.map((item, index) => ({
          id: `${id}-item-${index}`,
          name: item.name,
          spec: item.spec ?? '',
          quantity: 1,
          unit: '个',
          status: 'ok',
          note: '',
          standardRefs: [],
        })),
      },
    ],
    missingFields: [],
    status: 'partial',
  }
}

const rooms: LabRoom[] = [
  {
    id: 'room-1',
    floorId: 'floor-1',
    name: '化学实验室',
    width: 10,
    depth: 8,
    unitIds: ['u1'],
    experimentIds: [],
    sourceIds: [],
  },
  {
    id: 'room-2',
    floorId: 'floor-1',
    name: '物理实验室',
    width: 10,
    depth: 8,
    unitIds: ['u2'],
    experimentIds: [],
    sourceIds: [],
  },
]

const units: LabUnit[] = [
  unit('u1', 'room-1', [{ name: '烧杯', spec: '250mL' }, { name: '试管' }]),
  unit('u2', 'room-2', [{ name: '烧杯', spec: '500mL' }, { name: '天平' }]),
]

afterEach(() => cleanup())

describe('GlobalSearchResults', () => {
  it('搜索词为空时不渲染', () => {
    const { container } = render(
      <GlobalSearchResults query="  " rooms={rooms} units={units} onJump={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('跨房间列出全部命中，并显示房间 › 柜体 › 层路径', () => {
    render(<GlobalSearchResults query="烧杯" rooms={rooms} units={units} onJump={vi.fn()} />)
    expect(screen.getByText('全台账命中 2 条')).toBeTruthy()
    expect(screen.getByText(/化学实验室 › u1-code › 第一层/)).toBeTruthy()
    expect(screen.getByText(/物理实验室 › u2-code › 第一层/)).toBeTruthy()
  })

  it('点击命中透传 roomId 与 unitId', () => {
    const onJump = vi.fn()
    render(<GlobalSearchResults query="天平" rooms={rooms} units={units} onJump={onJump} />)
    fireEvent.click(screen.getByText('天平'))
    expect(onJump).toHaveBeenCalledWith('room-2', 'u2')
  })

  it('规格也参与匹配', () => {
    render(<GlobalSearchResults query="500mL" rooms={rooms} units={units} onJump={vi.fn()} />)
    expect(screen.getByText('全台账命中 1 条')).toBeTruthy()
  })

  it('无命中时给空态', () => {
    render(<GlobalSearchResults query="zzz" rooms={rooms} units={units} onJump={vi.fn()} />)
    expect(screen.getByTestId('lab-global-search-empty')).toBeTruthy()
  })
})

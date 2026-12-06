// =============================================================
// 紧凑布局的「返回」动作 (ADR 0015) — 两个数据钩子
// useReportsData.closePreview: 从预览退回列表后, 刷新列表不再替用户选中最新一份,
//                            直到再点开一份; 退回时作废在途的读取
// useSkillsData.closeEditor:  有未保存编辑时与切换技能走同一道确认, 否则直接回列表
// =============================================================

import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Skill } from '@shared/types'

const mocks = vi.hoisted(() => ({
  reportsList: vi.fn(),
  reportsRead: vi.fn(),
  skillList: vi.fn(),
  skillSave: vi.fn(),
  skillGet: vi.fn(),
  skillDelete: vi.fn(),
}))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    reports: { list: mocks.reportsList, read: mocks.reportsRead },
    skill: {
      list: mocks.skillList,
      save: mocks.skillSave,
      get: mocks.skillGet,
      delete: mocks.skillDelete,
    },
    agent: { runManual: vi.fn() },
  }),
  errText: (e: unknown) => String(e),
}))
vi.mock('../../../src/renderer/stores/toastStore', async () => (await import('../helpers/mock-toast')).mockToastStore)

import { useReportsData } from '../../../src/renderer/pages/Reports/hooks/useReportsData'
import { useSkillsData } from '../../../src/renderer/pages/Skills/hooks/useSkillsData'

const entry = (name: string) => ({ name, size: 1, mtimeMs: 1, ext: '.md' })
const skill = (name: string): Skill => ({
  name,
  description: '',
  content: `# ${name}`,
  source: 'user',
  filePath: `/skills/${name}.md`,
})
const SKILLS: Skill[] = [skill('a'), skill('b')]

async function flush(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.reportsList.mockResolvedValue({ success: true, entries: [entry('A'), entry('B')] })
  mocks.reportsRead.mockResolvedValue({ success: true, content: '内容' })
  mocks.skillList.mockResolvedValue(SKILLS)
  mocks.skillSave.mockResolvedValue({ success: true })
  mocks.skillGet.mockResolvedValue(null)
  mocks.skillDelete.mockResolvedValue({ success: true })
})
afterEach(() => vi.clearAllMocks())

describe('useReportsData.closePreview', () => {
  async function loaded() {
    const rendered = renderHook(() => useReportsData())
    await flush()
    return rendered
  }

  it('默认选中最新一份; 退回列表后刷新不再自动选中; 再点开一份后恢复默认', async () => {
    const { result } = await loaded()
    expect(result.current.selectedName).toBe('A')
    act(() => result.current.closePreview())
    expect(result.current.selectedName).toBeNull()

    mocks.reportsList.mockResolvedValue({ success: true, entries: [entry('B'), entry('C')] })
    await act(async () => {
      await result.current.fetchList()
    })
    await flush()
    expect(result.current.selectedName).toBeNull()

    act(() => {
      void result.current.select('C')
    })
    await waitFor(() => expect(result.current.content).toBe('内容'))
    // 点开过之后, 外部删掉 C 再刷新 → 恢复「重选首项」
    mocks.reportsList.mockResolvedValue({ success: true, entries: [entry('B')] })
    await act(async () => {
      await result.current.fetchList()
    })
    await waitFor(() => expect(result.current.selectedName).toBe('B'))
  })

  it('退回时作废在途的读取: 晚到的内容不写进来, 加载态不复位成真', async () => {
    let resolveRead: (value: { success: boolean; content: string }) => void = () => {}
    mocks.reportsRead.mockImplementation(() => new Promise((resolve) => (resolveRead = resolve)))
    const { result } = await loaded()
    await waitFor(() => expect(result.current.contentLoading).toBe(true))
    act(() => result.current.closePreview())
    expect(result.current.contentLoading).toBe(false)
    await act(async () => {
      resolveRead({ success: true, content: '晚到的内容' })
    })
    await flush()
    expect(result.current.content).toBe('')
    expect(result.current.selectedName).toBeNull()
    expect(result.current.contentLoading).toBe(false)
  })
})

describe('useSkillsData.closeEditor', () => {
  async function loaded() {
    const rendered = renderHook(() => useSkillsData())
    await flush()
    return rendered
  }

  it('没有未保存编辑: 直接回列表, 不弹确认', async () => {
    const { result } = await loaded()
    act(() => result.current.handleSelect(SKILLS[0]))
    expect(result.current.selected?.name).toBe('a')
    act(() => result.current.closeEditor())
    expect(result.current.selected).toBeNull()
    expect(result.current.confirmState.open).toBe(false)
  })

  it('有未保存编辑: 先确认, 同意后才回列表并清掉脏标记', async () => {
    const { result } = await loaded()
    act(() => result.current.handleSelect(SKILLS[0]))
    act(() => result.current.setEditContent('改了一半'))
    act(() => result.current.setDirty(true))
    act(() => result.current.closeEditor())
    expect(result.current.selected?.name).toBe('a')
    expect(result.current.confirmState.open).toBe(true)

    await act(async () => {
      await result.current.confirmState.onConfirm()
    })
    expect(result.current.selected).toBeNull()
    expect(result.current.dirty).toBe(false)
    expect(result.current.confirmState.open).toBe(false)
  })
})

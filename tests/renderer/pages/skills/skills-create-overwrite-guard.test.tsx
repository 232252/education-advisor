// =============================================================
// batch 142 — 新建/导入技能绕过脏守卫与重名确认(数据丢失)
// 缺陷: ①handleCreate 成功后直接 setSelected+setEditContent+setDirty(false),
// 不检查 dirty → 当前技能未保存编辑静默蒸发(handleSelect 有确认契约);
// ②创建/导入不查重,skill-service 无条件 writeFileSync → 同名"新建"
// 静默整文件覆盖既有技能内容还报"已创建"。
// 契约: 脏时创建须确认后才切换;重名创建/导入须覆盖确认,取消不写盘。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Skill } from '@shared/types'
import { toastMocks } from '../../helpers/mock-toast'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    skill: { list: mocks.list, save: mocks.save, get: mocks.get, delete: mocks.delete },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', async () => (await import('../../helpers/mock-toast')).mockToastStore)

import { useSkillsData } from '../../../../src/renderer/pages/Skills/hooks/useSkillsData'

function skill(name: string, content = `# ${name}`): Skill {
  return { name, description: '', content, source: 'user', filePath: `/skills/${name}.md` }
}

const SKILLS: Skill[] = [skill('skill-a', '# A body'), skill('skill-b', '# B body')]

async function flush(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

async function renderLoaded() {
  const rendered = renderHook(() => useSkillsData())
  await flush()
  return rendered
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue(SKILLS)
  mocks.save.mockResolvedValue({ success: true })
  mocks.get.mockResolvedValue(null)
  mocks.delete.mockResolvedValue({ success: true })
})

describe('handleCreate — 脏编辑保护', () => {
  it('当前技能有未保存编辑: 创建成功后先确认再切换,不静默丢内容', async () => {
    mocks.get.mockResolvedValue(skill('new-skill', 'new content'))
    const { result } = await renderLoaded()
    act(() => {
      result.current.handleSelect(SKILLS[0])
    })
    act(() => {
      result.current.setEditContent('# A precious edits')
      result.current.setDirty(true)
      result.current.setNewName('new-skill')
    })
    await act(async () => {
      await result.current.handleCreate()
    })
    // 创建本身成功,但不得直接覆盖编辑区
    expect(mocks.save).toHaveBeenCalledWith('new-skill', expect.any(String))
    expect(result.current.editContent).toBe('# A precious edits')
    expect(result.current.dirty).toBe(true)
    expect(result.current.confirmState.open).toBe(true)

    await act(async () => {
      result.current.confirmState.onConfirm()
    })
    await flush()
    expect(result.current.selected?.name).toBe('new-skill')
    expect(result.current.dirty).toBe(false)
  })
})

describe('handleCreate — 重名覆盖确认', () => {
  it('同名创建: 先确认覆盖,取消不写盘', async () => {
    const { result } = await renderLoaded()
    act(() => {
      result.current.setNewName('skill-a')
      result.current.setNewContent('overwrite content')
    })
    await act(async () => {
      await result.current.handleCreate()
    })
    // 缺陷形态: 直接 save 覆盖 skill-a 还报"已创建"
    expect(mocks.save).not.toHaveBeenCalled()
    expect(result.current.confirmState.open).toBe(true)
    expect(result.current.confirmState.message).toContain('skill-a')

    // 取消(仅关闭) → 不写盘
    act(() => {
      result.current.setConfirmState((s) => ({ ...s, open: false }))
    })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('确认覆盖后执行创建', async () => {
    mocks.get.mockResolvedValue(skill('skill-a', 'overwrite content'))
    const { result } = await renderLoaded()
    act(() => {
      result.current.setNewName('skill-a')
      result.current.setNewContent('overwrite content')
    })
    await act(async () => {
      await result.current.handleCreate()
    })
    await act(async () => {
      result.current.confirmState.onConfirm()
    })
    await flush()
    expect(mocks.save).toHaveBeenCalledWith('skill-a', 'overwrite content')
  })
})

describe('handleFileSelected — 重名导入覆盖确认', () => {
  it('导入同名 .md: 先确认,取消不写盘', async () => {
    const { result } = await renderLoaded()
    const file = new File(['# Imported'], 'skill-a.md', { type: 'text/markdown' })
    const target = { files: [file], value: 'x' }
    await act(async () => {
      await result.current.handleFileSelected({
        target,
      } as unknown as React.ChangeEvent<HTMLInputElement>)
    })
    expect(mocks.save).not.toHaveBeenCalled()
    expect(result.current.confirmState.open).toBe(true)

    await act(async () => {
      result.current.confirmState.onConfirm()
    })
    await flush()
    expect(mocks.save).toHaveBeenCalledWith('skill-a', '# Imported')
  })

  it('全新名导入不弹确认(回归锚)', async () => {
    const { result } = await renderLoaded()
    const file = new File(['# Imported'], 'note.md', { type: 'text/markdown' })
    await act(async () => {
      await result.current.handleFileSelected({
        target: { files: [file], value: 'x' },
      } as unknown as React.ChangeEvent<HTMLInputElement>)
    })
    expect(mocks.save).toHaveBeenCalledWith('note', '# Imported')
    expect(toastMocks.success).toHaveBeenCalledTimes(1)
  })
})
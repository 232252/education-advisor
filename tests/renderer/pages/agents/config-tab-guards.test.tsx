// =============================================================
// batch 48 — ConfigTab 编辑态保护 + 保存失败不假成功
// ① detail 引用变化(后台刷新/运行结束 refreshDetail)即整表重置,
//    未保存编辑被静默清空。契约: 同一 agent 的 dirty 态不被重置;
//    切换到另一 agent 仍正常重置。
// ② onUpdate 业务失败只 toast 不 throw(list-slice),handleSave
//    await 后无条件 setDirty(false) → 失败也显示"已保存"。
//    契约: updateAgent 失败须 throw,dirty 保持。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAgent } from '../../__fixtures__/make'

const mocks = vi.hoisted(() => ({
  mcpList: vi.fn(),
  update: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    mcp: { list: mocks.mcpList },
    agent: { update: mocks.update },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { ConfigTab } from '../../../../src/renderer/pages/Agents/components/ConfigTab'
import { useAgentStore } from '../../../../src/renderer/stores/agent/store'

const detailA = {
  ...makeAgent({ id: 'a1', name: '助手A' }),
  description: '描述A',
  modelTier: 'high_quality',
  mcpServers: [],
  soulContent: '',
  rulesContent: '',
  executionHistory: [],
} as never
const detailB = { ...detailA, id: 'a2', name: '助手B', description: '描述B' } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.mcpList.mockResolvedValue({ success: true, servers: [] })
  mocks.update.mockResolvedValue({ success: true })
})

describe('ConfigTab — 编辑态保护', () => {
  it('同一 agent 刷新(detail 新引用)不清空未保存编辑', async () => {
    const { rerender } = render(<ConfigTab detail={detailA} onUpdate={async () => {}} />)
    const nameInput = screen.getByLabelText('名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '新名字未保存' } })
    expect(nameInput.value).toBe('新名字未保存')

    // 后台刷新: 同一 agent 的 detail 新对象(服务端旧值)
    rerender(<ConfigTab detail={{ ...detailA } as never} onUpdate={async () => {}} />)
    expect(nameInput.value).toBe('新名字未保存')
    expect(screen.getByText('未保存')).toBeTruthy()
  })

  it('切换到另一 agent 时表单正常重置', () => {
    const { rerender } = render(<ConfigTab detail={detailA} onUpdate={async () => {}} />)
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '编辑中' } })
    rerender(<ConfigTab detail={detailB} onUpdate={async () => {}} />)
    expect((screen.getByLabelText('名称') as HTMLInputElement).value).toBe('助手B')
  })
})

describe('ConfigTab — 保存失败不假成功', () => {
  it('update 返回 {success:false} 时保持未保存态', async () => {
    mocks.update.mockResolvedValue({ success: false, error: 'agent 已删除' })
    useAgentStore.setState({ selectedAgentId: 'a1', agents: [], selectedDetail: null })
    const onUpdate = useAgentStore.getState().updateAgent
    render(<ConfigTab detail={detailA} onUpdate={onUpdate} />)
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '改个名' } })
    fireEvent.click(screen.getByText('保存'))
    // 等保存流程结束(按钮回到可用),再断言状态 — 避免保存中假绿
    await vi.waitFor(() =>
      expect((screen.getByText('保存') as HTMLButtonElement).disabled).toBe(false),
    )
    expect(mocks.update).toHaveBeenCalled()
    // 失败后仍是"未保存",不得显示"已保存"
    expect(screen.getByText('未保存')).toBeTruthy()
    expect(screen.queryByText('已保存')).toBeNull()
  })
})
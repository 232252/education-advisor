// =============================================================
// batch 48 — ProfileTab 编辑态保护 + setStudentMeta 信封
// ① [profileData] 引用变化即 setForm 重置: 编辑中后台刷新
//    把未保存输入冲掉。契约: editing 态不回填;换学生仍重置。
// ② setStudentMeta 返回 {success:false} 被忽略仍提示"档案已保存"。
//    契约: 失败给保存失败提示。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  profileSet: vi.fn(),
  setStudentMeta: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    profile: { set: mocks.profileSet },
    eaa: { setStudentMeta: mocks.setStudentMeta },
  }),
}))

import { ProfileTab } from '../../../../src/renderer/pages/Students/tabs/ProfileTab'

const student = { name: '张三', class_id: 'G7-1', status: 'Active', groups: [], roles: [] } as never
const profileData = { gender: '男', phone: '13800000000', classId: 'G7-1' } as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.profileSet.mockResolvedValue({ success: true })
  mocks.setStudentMeta.mockResolvedValue({ success: true })
})

describe('ProfileTab — 编辑态保护', () => {
  it('编辑中 profileData 刷新不清空未保存输入', () => {
    const { rerender } = render(
      <ProfileTab student={student} profileData={profileData} onUpdate={() => {}} />,
    )
    fireEvent.click(screen.getByText('✏️ 编辑'))
    const phoneInput = screen.getByDisplayValue('13800000000') as HTMLInputElement
    fireEvent.change(phoneInput, { target: { value: '13500000000' } })

    // 后台刷新: profileData 新引用(服务端旧值)
    rerender(
      <ProfileTab
        student={student}
        profileData={{ ...profileData } as never}
        onUpdate={() => {}}
      />,
    )
    expect((screen.getByDisplayValue('13500000000') as HTMLInputElement).value).toBe('13500000000')
  })

  it('换学生时表单正常重置', () => {
    const { rerender } = render(
      <ProfileTab student={student} profileData={profileData} onUpdate={() => {}} />,
    )
    fireEvent.click(screen.getByText('✏️ 编辑'))
    fireEvent.change(screen.getByDisplayValue('13800000000'), { target: { value: '13500000000' } })
    const studentB = { name: '李四', class_id: 'G7-1', status: 'Active', groups: [], roles: [] } as never
    rerender(
      <ProfileTab
        student={studentB}
        profileData={{ gender: '女', phone: '13500000001' } as never}
        onUpdate={() => {}}
      />,
    )
    // reset exits editing → read-only view renders the phone as text, not an input
    expect(screen.getByText('13500000001')).toBeTruthy()
  })
})

describe('ProfileTab — setStudentMeta 信封', () => {
  it('元数据同步失败时提示保存失败而非档案已保存', async () => {
    mocks.setStudentMeta.mockResolvedValue({ success: false, error: 'EAA 不可用' })
    render(<ProfileTab student={student} profileData={profileData} onUpdate={() => {}} />)
    fireEvent.click(screen.getByText('✏️ 编辑'))
    fireEvent.click(screen.getByText('💾 保存'))
    await waitFor(() => expect(mocks.setStudentMeta).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText(/保存失败/)).toBeTruthy())
    expect(screen.queryByText('档案已保存')).toBeNull()
  })
})
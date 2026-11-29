// =============================================================
// batch 253 — 档案选项卡的外壳:档案没加载成功时不进编辑表单
//
// 缺陷形态:profile.get 失败(或还没落定)时 useStudentProfileData 给出的 profileData 是 {},
// StudentProfile 照样渲染 ProfileTab,表单用 {} 播种 —— 教师改一个字段保存,走的是
// 「班级为空 → 清掉 EAA 班级」,学生从班里消失。错误被 hook 丢弃,页面上没有任何提示。
// =============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ profileSet: vi.fn(), setStudentMeta: vi.fn() }))

vi.mock('../../../../src/renderer/lib/ipc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/renderer/lib/ipc-client')>()),
  getAPI: () => ({
    profile: { set: mocks.profileSet },
    eaa: { setStudentMeta: mocks.setStudentMeta },
  }),
}))

import { ProfilePanel } from '../../../../src/renderer/pages/Students/tabs/ProfilePanel'

const student = { name: '张三', class_id: 'G7-1', status: 'Active', groups: [], roles: [] } as never

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ProfilePanel — 档案加载状态决定能不能编辑', () => {
  it('加载失败:给出提示和重试,不渲染编辑表单', () => {
    const onRetry = vi.fn()
    render(
      <ProfilePanel
        student={student}
        profileData={{}}
        state="error"
        error={new Error('profile fetch failed')}
        onRetry={onRetry}
        onUpdate={() => {}}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain('档案加载失败')
    expect(screen.queryByText('✏️ 编辑')).toBeNull()
    fireEvent.click(screen.getByText('重试'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('还没加载完:显示加载中,不渲染编辑表单', () => {
    render(
      <ProfilePanel
        student={student}
        profileData={{}}
        state="loading"
        onRetry={() => {}}
        onUpdate={() => {}}
      />,
    )
    expect(screen.getByText(/加载中/)).toBeTruthy()
    expect(screen.queryByText('✏️ 编辑')).toBeNull()
  })

  it('加载成功:渲染编辑表单', () => {
    render(
      <ProfilePanel
        student={student}
        profileData={{ phone: '13800000000' }}
        state="ready"
        onRetry={() => {}}
        onUpdate={() => {}}
      />,
    )
    expect(screen.getByText('✏️ 编辑')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

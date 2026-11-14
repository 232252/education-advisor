// =============================================================
// ClassFormDialog — 编号无法自动生成时的填写引导(O2)
// CDP 实测: 名称不含阿拉伯数字班号(如"测试一班")时编号留空,
// 保存被校验拦下但界面无任何引导,用户不知道卡在哪。
// =============================================================

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClassFormDialog } from '../../../../src/renderer/pages/Classes/components/ClassFormDialog'

afterEach(() => cleanup())

const baseProps = {
  classes: [],
  editingId: null,
  saving: false,
  templateId: '',
  nameOptions: [],
  gradeOptions: [],
  onClose: vi.fn(),
  onApplyTemplate: vi.fn(),
  onClassIdChange: vi.fn(),
  onNameChange: vi.fn(),
  onGradeChange: vi.fn(),
  onTeacherChange: vi.fn(),
  onNoteChange: vi.fn(),
  onSave: vi.fn(),
}

describe('ClassFormDialog 编号填写引导', () => {
  it('新建且名称无法解析出班号、编号为空 → 显示手动填写引导', () => {
    render(
      <ClassFormDialog
        {...baseProps}
        autoClassId={true}
        form={{ class_id: '', name: '测试一班', grade: '七年级', note: '', teacher: '' }}
      />,
    )
    expect(screen.getByText(/无法从名称自动识别班号/)).toBeTruthy()
  })

  it('编号已生成 → 不显示手动填写引导', () => {
    render(
      <ClassFormDialog
        {...baseProps}
        autoClassId={true}
        form={{ class_id: 'G7-1', name: '七年级1班', grade: '七年级', note: '', teacher: '' }}
      />,
    )
    expect(screen.queryByText(/无法从名称自动识别班号/)).toBeNull()
  })

  it('名称为空(尚未输入) → 不显示引导,避免打扰', () => {
    render(
      <ClassFormDialog
        {...baseProps}
        autoClassId={true}
        form={{ class_id: '', name: '', grade: '', note: '', teacher: '' }}
      />,
    )
    expect(screen.queryByText(/无法从名称自动识别班号/)).toBeNull()
  })

  it('编辑模式编号不可改 → 不显示引导', () => {
    render(
      <ClassFormDialog
        {...baseProps}
        editingId="c1"
        autoClassId={false}
        form={{ class_id: 'G7-1', name: '自定义名', grade: '七年级', note: '', teacher: '' }}
      />,
    )
    expect(screen.queryByText(/无法从名称自动识别班号/)).toBeNull()
  })
})
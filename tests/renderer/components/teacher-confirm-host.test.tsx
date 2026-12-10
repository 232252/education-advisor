// =============================================================
// TeacherConfirmHost — 对话工具的教师点击确认框
// 覆盖: 设置修改(settings-write)与远程访问操作(remote-control)各有各的文案;
//       未知类型走中性兜底,不再显示成「删除考试」;
//       确认 / 取消分别回传 true / false;原有三种类型不受影响
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TeacherConfirmRequest } from '../../../src/shared/api/teacher-confirm'

const api = vi.hoisted(() => ({ respond: vi.fn(), onRequest: vi.fn() }))

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ teacherConfirm: api }),
  errText: (e: unknown) => String(e),
}))
vi.mock('../../../src/renderer/components/ConfirmDialog', () => ({
  ConfirmDialog: ({
    title,
    message,
    confirmText,
    cancelText,
    extraActionText,
    onExtraAction,
    onConfirm,
    onCancel,
    variant,
  }: {
    title: string
    message: string
    confirmText: string
    cancelText: string
    extraActionText?: string
    onExtraAction?: () => void
    onConfirm: () => void
    onCancel: () => void
    variant?: string
  }) => (
    <div role="dialog" data-variant={variant ?? 'default'}>
      <h2>{title}</h2>
      <p>{message}</p>
      {extraActionText && (
        <button type="button" onClick={onExtraAction}>
          {extraActionText}
        </button>
      )}
      <button type="button" onClick={onConfirm}>
        {confirmText}
      </button>
      <button type="button" onClick={onCancel}>
        {cancelText}
      </button>
    </div>
  ),
}))
vi.mock('../../../src/renderer/pages/Grading/components/ExtremeAiConfirm', () => ({
  ExtremeAiConfirmDialog: ({ detail }: { detail?: string }) => (
    <div role="dialog" data-testid="extreme-dialog">{detail}</div>
  ),
}))

import { TeacherConfirmHost } from '../../../src/renderer/components/TeacherConfirmHost'
import { TEACHER_CONFIRM_CHANGED } from '../../../src/renderer/lib/teacher-confirm-events'

type Listener = (req: TeacherConfirmRequest) => void
let sequence = 0

function push(req: Partial<TeacherConfirmRequest> & Pick<TeacherConfirmRequest, 'kind'>): void {
  const listener = api.onRequest.mock.calls[0]?.[0] as Listener | undefined
  if (!listener) throw new Error('TeacherConfirmHost 没有订阅确认请求')
  sequence += 1
  act(() => listener({ id: `req-${sequence}`, ...req }))
}

beforeEach(() => {
  vi.clearAllMocks()
  sequence = 0
  api.onRequest.mockImplementation(() => () => {})
  render(<TeacherConfirmHost />)
})
afterEach(cleanup)

const DELEGATE = '同意，这次剩下的也交给你'

describe('「同意，这次剩下的也交给你」(ADR 0023)', () => {
  const DELEGABLE_KINDS = ['lab-write', 'settings-write', 'remote-control'] as const

  it('主进程说这次能委托:多一个按钮;点了回传「确认」并带「也交给你」,框关掉', () => {
    push({ kind: 'lab-write', detail: '写入试管', canDelegate: true })
    fireEvent.click(screen.getByRole('button', { name: DELEGATE }))
    expect(api.respond).toHaveBeenCalledWith('req-1', true, true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('三类可委托的都这样', () => {
    for (const kind of DELEGABLE_KINDS) {
      push({ kind, canDelegate: true })
      expect(screen.getByRole('button', { name: DELEGATE }), kind).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: DELEGATE }))
      expect(api.respond).toHaveBeenLastCalledWith(`req-${sequence}`, true, true)
    }
  })

  it('主进程没说能委托(canDelegate 没带 / false):三类都没有这个按钮', () => {
    for (const canDelegate of [undefined, false]) {
      for (const kind of DELEGABLE_KINDS) {
        push({ kind, canDelegate })
        expect(screen.queryByRole('button', { name: DELEGATE }), `${kind}/${canDelegate}`).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: /取消/ }))
        expect(api.respond).toHaveBeenLastCalledWith(`req-${sequence}`, false)
      }
    }
  })

  it('删除考试:主进程哪怕标了 canDelegate=true,界面也不出这个按钮', () => {
    push({ kind: 'delete-exam', detail: '期中考试', canDelegate: true })
    expect(screen.queryByRole('button', { name: DELEGATE })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    expect(api.respond).toHaveBeenCalledWith('req-1', true)
  })

  it('极致 AI:哪怕标了 canDelegate=true,也还是那一个对话框、回传不带委托', () => {
    push({ kind: 'extreme-grading', detail: '期中数学', canDelegate: true })
    expect(screen.getByTestId('extreme-dialog').textContent).toBe('期中数学')
    expect(screen.queryByRole('button', { name: DELEGATE })).toBeNull()
  })

  it('以后新增而这里没配文案的类型:不出这个按钮', () => {
    push({ kind: 'some-future-kind' as never, canDelegate: true })
    expect(screen.queryByRole('button', { name: DELEGATE })).toBeNull()
  })

  it('点普通的「确认写入」:只回传确认,不带委托', () => {
    push({ kind: 'lab-write', canDelegate: true })
    fireEvent.click(screen.getByRole('button', { name: '确认写入' }))
    expect(api.respond).toHaveBeenCalledWith('req-1', true)
    expect(api.respond).not.toHaveBeenCalledWith('req-1', true, true)
  })

  it('答完之后通知对话页重新列出本对话的委托(点了「也交给你」它才会出现)', async () => {
    const changed = vi.fn()
    window.addEventListener(TEACHER_CONFIRM_CHANGED, changed)
    try {
      push({ kind: 'lab-write', canDelegate: true })
      fireEvent.click(screen.getByRole('button', { name: DELEGATE }))
      await waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
    } finally {
      window.removeEventListener(TEACHER_CONFIRM_CHANGED, changed)
    }
  })

  it('回传本身失败也要通知(由主进程判定有没有登记,界面只负责重新列出)', async () => {
    api.respond.mockRejectedValueOnce(new Error('bridge closed'))
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    const changed = vi.fn()
    window.addEventListener(TEACHER_CONFIRM_CHANGED, changed)
    try {
      push({ kind: 'lab-write', canDelegate: true })
      fireEvent.click(screen.getByRole('button', { name: DELEGATE }))
      await waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
      expect(errorLog).toHaveBeenCalled()
    } finally {
      window.removeEventListener(TEACHER_CONFIRM_CHANGED, changed)
      errorLog.mockRestore()
    }
  })
})

describe('TeacherConfirmHost', () => {
  it('settings-write:标题、说明、按钮都是「修改设置」,写明改的是哪一项', () => {
    push({ kind: 'settings-write', detail: '远程访问 → 开' })
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('data-variant')).toBe('default')
    expect(dialog.querySelector('h2')?.textContent).toBe('修改应用设置？')
    expect(dialog.textContent).toContain('对话里的 AI 请求修改一项应用设置')
    expect(dialog.textContent).toContain('远程访问 → 开')
    expect(dialog.textContent).toContain('确认修改')
    expect(dialog.textContent).toContain('取消，不修改')
    expect(dialog.textContent).not.toContain('删除')
  })

  it('remote-control:标题、说明、按钮都是「远程访问操作」', () => {
    push({ kind: 'remote-control', detail: '断开当前控制者并作废配对' })
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('h2')?.textContent).toBe('远程访问操作？')
    expect(dialog.textContent).toContain('对话里的 AI 请求对远程访问做一项操作')
    expect(dialog.textContent).toContain('断开当前控制者并作废配对')
    expect(dialog.textContent).toContain('确认执行')
    expect(dialog.textContent).toContain('取消，不执行')
    expect(dialog.textContent).not.toContain('删除')
  })

  it('点确认回传 true,点取消回传 false,并且从队列里拿掉', () => {
    push({ kind: 'remote-control', detail: '关闭远程访问' })
    fireEvent.click(screen.getByRole('button', { name: '取消，不执行' }))
    expect(api.respond).toHaveBeenCalledWith('req-1', false)
    expect(screen.queryByRole('dialog')).toBeNull()

    push({ kind: 'settings-write', detail: '启用实验室管理 → 关' })
    fireEvent.click(screen.getByRole('button', { name: '确认修改' }))
    expect(api.respond).toHaveBeenCalledWith('req-2', true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('没带 detail 时也有完整的说明', () => {
    push({ kind: 'settings-write' })
    expect(screen.getByRole('dialog').textContent).toContain('对话里的 AI 请求修改一项应用设置')
  })
})

describe('未知类型不再显示成「删除考试」', () => {
  it('以后新增而这里没配文案的类型:中性的兜底对话框', () => {
    push({ kind: 'some-future-kind' as never, detail: '做一件新事情' })
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('data-variant')).toBe('default')
    expect(dialog.querySelector('h2')?.textContent).toBe('确认这项操作？')
    expect(dialog.textContent).toContain('做一件新事情')
    expect(dialog.textContent).not.toContain('删除')
  })

  it('兜底对话框没带 detail 时给一句通用说明;确认 / 取消照样回传', () => {
    push({ kind: 'some-future-kind' as never })
    expect(screen.getByRole('dialog').textContent).toContain('对话里的 AI 请求执行一项操作')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(api.respond).toHaveBeenCalledWith('req-1', false)
  })
})

describe('原有类型不受影响', () => {
  it('delete-exam 仍是红色危险框,文案不变', () => {
    push({ kind: 'delete-exam', detail: '期中考试' })
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('data-variant')).toBe('danger')
    expect(dialog.querySelector('h2')?.textContent).toBe('删除这场考试？')
    expect(dialog.textContent).toContain('期中考试')
    expect(dialog.textContent).toContain('确认删除')
  })

  it('lab-write 仍是实验室台账写入', () => {
    push({ kind: 'lab-write', detail: '写入器材 烧杯' })
    expect(screen.getByRole('dialog').querySelector('h2')?.textContent).toBe('实验室台账写入')
  })

  it('extreme-grading 仍走批改页那个对话框', () => {
    push({ kind: 'extreme-grading', detail: '极致 AI' })
    expect(screen.getByTestId('extreme-dialog').textContent).toBe('极致 AI')
  })

  it('grading-write(删除批改任务 / 已批过的改量规): 红色危险框、写明详情,没有委托按钮', () => {
    push({ kind: 'grading-write', detail: '删除批改任务「周测」(3 份卷)', canDelegate: true })
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('data-variant')).toBe('danger')
    expect(dialog.querySelector('h2')?.textContent).toBe('批改作业：这项操作不能撤销？')
    expect(dialog.textContent).toContain('删除批改任务「周测」(3 份卷)')
    expect(dialog.textContent).toContain('不能撤销')
    expect(screen.queryByRole('button', { name: '同意，这次剩下的也交给你' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '确认' }))
    expect(api.respond).toHaveBeenCalledWith('req-1', true)
  })
})

describe('多个确认请求排队', () => {
  it('前一个答完才轮到下一个', async () => {
    push({ id: 'req-1', kind: 'remote-control', detail: '关闭远程访问' })
    expect(screen.getByRole('dialog').textContent).toContain('关闭远程访问')
    push({ id: 'req-2', kind: 'settings-write', detail: '远程访问 → 开' })
    // 第二个还在队列里,界面上仍是第一个
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog').textContent).toContain('关闭远程访问')
    fireEvent.click(screen.getByRole('button', { name: '确认执行' }))
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('远程访问 → 开'))
    expect(api.respond).toHaveBeenCalledTimes(1)
  })
})

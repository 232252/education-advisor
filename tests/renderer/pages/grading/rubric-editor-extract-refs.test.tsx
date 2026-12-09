// =============================================================
// RubricEditor — 「从样卷识别」交给主进程的文件引用
// 契约(#69 起桌面主窗口也走 Web 桥, 主线回归):
//   网页版(手机与桌面主窗口)选出来的是上传得到的不透明 fileId, 必须以 { fileId, name } 送出;
//   以前整串当路径送, 主进程一律拒掉:「识别失败: Web 上传文件必须提供非空 fileId」。
//   桌面(不走桥)照旧是路径, 连同文件名一起送。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RubricQuestion } from '../../../../src/shared/types'

const mocks = vi.hoisted(() => ({ extractRubric: vi.fn() }))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFileRefs: vi.fn(), pickFolder: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { extractRubric: mocks.extractRubric } }),
}))

import { pickFileRefs } from '../../../../src/renderer/lib/dialog'
import { RubricEditor } from '../../../../src/renderer/pages/Grading/components/RubricEditor'

const pickFileRefsMock = vi.mocked(pickFileRefs)
const EXTRACTED = [{ title: '一、选择题', fullMark: 10, referenceAnswer: 'A C B D A' }]

function setup(value: RubricQuestion[] = []) {
  const onChange = vi.fn()
  render(<RubricEditor value={value} onChange={onChange} />)
  return { onChange }
}

describe('RubricEditor — 从样卷识别交给主进程的文件引用', () => {
  beforeEach(() => {
    pickFileRefsMock.mockReset()
    mocks.extractRubric.mockReset()
    mocks.extractRubric.mockResolvedValue({ success: true, data: EXTRACTED })
  })

  it('网页版(手机与桌面主窗口): 上传得到的 fileId 以 { fileId, name } 送出, 识别结果照常落进量规', async () => {
    const { onChange } = setup()
    pickFileRefsMock.mockResolvedValue([
      { name: '答案第1页.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: '答案第2页.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
    ])
    fireEvent.click(screen.getByText('从样卷识别'))
    await waitFor(() => expect(mocks.extractRubric).toHaveBeenCalledTimes(1))
    expect(mocks.extractRubric).toHaveBeenCalledWith([
      { name: '答案第1页.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: '答案第2页.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
    ])
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ title: '一、选择题' })]))
    expect(screen.queryByText(/识别失败/)).toBeNull()
  })

  it('桌面(不走桥): 路径连同文件名一起送出', async () => {
    setup()
    pickFileRefsMock.mockResolvedValue([{ name: '答案.jpg', path: 'C:/扫描/答案.jpg' }])
    fireEvent.click(screen.getByText('从样卷识别'))
    await waitFor(() => expect(mocks.extractRubric).toHaveBeenCalledWith([{ name: '答案.jpg', path: 'C:/扫描/答案.jpg' }]))
  })

  it('已有题目时照旧先确认覆盖: 点了「继续」才选文件、才调识别', async () => {
    setup([{ id: 'q-1', order: 1, title: '第一题', fullMark: 10, referenceAnswer: '' }] as RubricQuestion[])
    pickFileRefsMock.mockResolvedValue([{ name: '答案.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' }])
    fireEvent.click(screen.getByText('从样卷识别'))
    expect(pickFileRefsMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('继续'))
    await waitFor(() => expect(mocks.extractRubric).toHaveBeenCalledTimes(1))
    expect(mocks.extractRubric).toHaveBeenCalledWith([{ name: '答案.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' }])
  })

  it('取消选择: 不调识别', async () => {
    setup()
    pickFileRefsMock.mockResolvedValue([])
    fireEvent.click(screen.getByText('从样卷识别'))
    await waitFor(() => expect(pickFileRefsMock).toHaveBeenCalledTimes(1))
    expect(mocks.extractRubric).not.toHaveBeenCalled()
  })
})

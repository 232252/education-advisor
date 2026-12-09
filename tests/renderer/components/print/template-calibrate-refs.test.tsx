// =============================================================
// TemplateCalibrateDialog — 母版标定交给主进程的文件引用
// 契约(#69 起桌面主窗口也走 Web 桥, 主线回归):
//   网页版(手机与桌面主窗口)选出来的是上传得到的不透明 fileId, 必须以 { fileId, name } 送出;
//   以前整串当路径送, 主进程拒掉, 套打的母版标定在电脑上做不了。
//   桌面(不走桥)照旧是路径, 连同文件名一起送。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ calibrateOverlayTemplate: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFileRefs: vi.fn(), pickFolder: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ grading: { calibrateOverlayTemplate: mocks.calibrateOverlayTemplate } }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: mocks.toastSuccess, warning: vi.fn(), info: vi.fn() },
}))

import { pickFileRefs } from '../../../../src/renderer/lib/dialog'
import { TemplateCalibrateDialog } from '../../../../src/renderer/components/print/TemplateCalibrateDialog'

const pickFileRefsMock = vi.mocked(pickFileRefs)
const RESULT = { success: true, data: { result: { located: 3, missing: [], pages: 1, quadsOk: 1 } } }

function setup() {
  const onDone = vi.fn()
  render(<TemplateCalibrateDialog taskId="task-1" onClose={vi.fn()} onDone={onDone} />)
  return { onDone }
}

describe('TemplateCalibrateDialog — 母版标定交给主进程的文件引用', () => {
  beforeEach(() => {
    pickFileRefsMock.mockReset()
    mocks.calibrateOverlayTemplate.mockReset()
    mocks.toastSuccess.mockReset()
    mocks.calibrateOverlayTemplate.mockResolvedValue(RESULT)
  })

  it('网页版(手机与桌面主窗口): 上传得到的 fileId 以 { fileId, name } 送出', async () => {
    const { onDone } = setup()
    pickFileRefsMock.mockResolvedValue([
      { name: '样卷第1页.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: '样卷第2页.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
    ])
    fireEvent.click(screen.getByText('选择样卷图片'))
    await waitFor(() => expect(screen.getByText('2 张已选')).toBeTruthy())
    fireEvent.click(screen.getByText('开始标定'))
    await waitFor(() => expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledTimes(1))
    expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledWith('task-1', [
      { name: '样卷第1页.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' },
      { name: '样卷第2页.jpg', fileId: 'f_bbbbbbbbbbbbbbbbbbbb' },
    ])
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  // 主线既有: 这三处拿 t() 配模板串当兜底, 字典里有占位符却没人替换, 界面上写的是「{n} 张已选」
  it('带数字的文案里的占位符要替换掉, 不把「{n}」「{pages}」原样显示给教师', async () => {
    setup()
    pickFileRefsMock.mockResolvedValue([{ name: '样卷.jpg', fileId: 'f_aaaaaaaaaaaaaaaaaaaa' }])
    fireEvent.click(screen.getByText('选择样卷图片'))
    await waitFor(() => expect(screen.getByText('1 张已选')).toBeTruthy())
    fireEvent.click(screen.getByText('开始标定'))
    await waitFor(() => expect(screen.getByText('1 页 · 四角 1/1 · 定位 3 题')).toBeTruthy())
    expect(mocks.toastSuccess).toHaveBeenCalledWith('样卷已标定: 定位 3 题')
    expect(document.body.textContent).not.toMatch(/\{(n|pages|quads|located)\}/)
  })

  it('桌面(不走桥): 路径连同文件名一起送出', async () => {
    setup()
    pickFileRefsMock.mockResolvedValue([{ name: '样卷.jpg', path: 'C:/扫描/样卷.jpg' }])
    fireEvent.click(screen.getByText('选择样卷图片'))
    await waitFor(() => expect(screen.getByText('1 张已选')).toBeTruthy())
    fireEvent.click(screen.getByText('开始标定'))
    await waitFor(() =>
      expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledWith('task-1', [
        { name: '样卷.jpg', path: 'C:/扫描/样卷.jpg' },
      ]),
    )
  })

  it('选了超过 8 个只留前 8 个', async () => {
    setup()
    pickFileRefsMock.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({ name: `p${i + 1}.jpg`, fileId: `f_${i}_aaaaaaaaaaaaaaaaaaa` })),
    )
    fireEvent.click(screen.getByText('选择样卷图片'))
    await waitFor(() => expect(screen.getByText('8 张已选')).toBeTruthy())
    fireEvent.click(screen.getByText('开始标定'))
    await waitFor(() => expect(mocks.calibrateOverlayTemplate).toHaveBeenCalledTimes(1))
    expect(mocks.calibrateOverlayTemplate.mock.calls[0][1]).toHaveLength(8)
  })
})

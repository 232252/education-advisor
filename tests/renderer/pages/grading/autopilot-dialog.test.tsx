// =============================================================
// AutopilotDialog — 「完全交给 AI」弹层
// 契约:
//   - 能在页面上说清楚的输入问题(没起名 / 没选作业 / 考试卷没选原卷)不劳主进程, 留在表单;
//   - 考试卷必须选原卷, 日常作业可以不选; 作业可以是文件、文件夹(电脑上)或两者混着;
//   - 批改模式缺省: 考试卷标准 / 日常作业快改; 教师自己选过就不替他改;
//   - 极致 AI 模式: 选它先弹费用确认, 确认过才随提交带 extremeConfirmed; 取消则档位不变;
//   - 任务没建(输入有问题): 留在表单并显示错误; 建好后某一步没走完: 说明停在哪一步、
//     一键打开任务; 走完了: 摘要 + 批完汇报到了换成结果卡;
//   - 整理期间点「在后台继续」把弹层关了: 回执改送通知中心(不然停在哪一步没人知道);
//     弹层还开着就不送(弹层里已经说了);
//   - 手机(网页版): 没有「选文件夹」, 选出来的文件以 fileId 送出。
// =============================================================

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingAutopilotOutcome } from '@shared/api/grading'
import type { AutopilotRunResult } from '../../../../src/renderer/pages/Grading/hooks/useGradingData'
import { pickFileRefs, pickFolder } from '../../../../src/renderer/lib/dialog'
import {
  isWebUiRuntime,
  setWebUiCapabilities,
  setWebUiRuntime,
} from '../../../../src/renderer/lib/runtime-env'
import { useGradingCompletionStore } from '../../../../src/renderer/stores/gradingCompletionStore'
import { useNotificationStore } from '../../../../src/renderer/stores/notificationStore'

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFileRefs: vi.fn(), pickFolder: vi.fn() }))

import { AutopilotDialog } from '../../../../src/renderer/pages/Grading/components/AutopilotDialog'

const pickFileRefsMock = vi.mocked(pickFileRefs)
const pickFolderMock = vi.mocked(pickFolder)

const STARTED: GradingAutopilotOutcome = {
  ok: true,
  taskId: 't1',
  name: 'x',
  semester: 's',
  kind: 'exam',
  rubricQuestions: 5,
  papers: 40,
  assigned: 38,
  unresolved: 2,
  merged: 0,
  duplicates: [],
  gradingStarted: true,
  autoPublish: true,
  gradingStrategy: 'standard',
  hint: 'h',
}

function setup(result: GradingAutopilotOutcome = STARTED) {
  const onRun = vi.fn(async (_input: unknown): Promise<AutopilotRunResult> => ({
    status: 'outcome',
    outcome: result,
  }))
  const onClose = vi.fn()
  const onOpenTask = vi.fn()
  render(
    <AutopilotDialog
      classOptions={[{ classId: 'c1', name: '九班' }]}
      running={false}
      onClose={onClose}
      onRun={onRun}
      onOpenTask={onOpenTask}
    />,
  )
  return { onRun, onClose, onOpenTask }
}

const nameInput = () => document.getElementById('autopilot-name') as HTMLInputElement

/** 选文件的替身给出的引用与真的 pickFileRefs 同形: 桌面 { name, path }, 走 Web 桥 { name, fileId } */
const refOf = (picked: string) =>
  isWebUiRuntime()
    ? { name: `${picked}.jpg`, fileId: picked }
    : { name: picked.slice(picked.lastIndexOf('/') + 1), path: picked }

/**
 * 等的是表单真的显示「已选 N 个文件」, 不是替身被调用: 选出来的文件要到 await 之后才写进状态,
 * 慢调度器下只等替身就会拿着还没选上的表单去点「开始」。
 * 同一个表单里再选一次而个数没变时等不出来 —— 现有用例没有这种写法, 要写就换个可区分的等待条件。
 */
async function pickInto(button: string, summaryTestId: string, paths: string[]) {
  pickFileRefsMock.mockResolvedValueOnce(paths.map(refOf))
  fireEvent.click(screen.getByRole('button', { name: button }))
  await waitFor(() =>
    expect(screen.getByTestId(summaryTestId).textContent).toContain(`已选 ${paths.length} 个文件`),
  )
}

const pickHomework = (paths: string[]) => pickInto('选择文件', 'autopilot-homework-summary', paths)
const pickSamples = (paths: string[]) => pickInto('选择原卷', 'autopilot-sample-summary', paths)

beforeEach(() => {
  vi.clearAllMocks()
  setWebUiRuntime(false)
  setWebUiCapabilities([])
  useGradingCompletionStore.getState().clear()
  useNotificationStore.getState().clear()
  pickFolderMock.mockResolvedValue(null)
  pickFileRefsMock.mockResolvedValue([])
})

describe('AutopilotDialog — 表单与输入检查', () => {
  it('默认是考试卷: 任务名有缺省值, 原卷必填; 没选作业就点开始 → 页面内提示, 不去主进程', async () => {
    const { onRun } = setup()
    // 缺省任务名: 今天的月份(从 1 数)与日子 + 考试批改
    expect(nameInput().value).toBe(`${new Date().getMonth() + 1}月${new Date().getDate()}日 考试批改`)
    expect(nameInput().value.length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    expect(onRun).not.toHaveBeenCalled()
    expect(screen.getByTestId('autopilot-failure').textContent).toContain('请先选择学生作业')
    // 选了作业、没选原卷: 考试卷必须选
    await pickHomework(['C:/tmp/a.jpg'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    expect(onRun).not.toHaveBeenCalled()
    expect(screen.getByTestId('autopilot-failure').textContent).toContain('考试卷需要原卷')
  })

  it('任务名清空后提交 → 提示起名', async () => {
    const { onRun } = setup()
    fireEvent.change(nameInput(), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    expect(screen.getByTestId('autopilot-failure').textContent).toContain('起个名字')
    expect(onRun).not.toHaveBeenCalled()
  })

  it('「班级 / 批改模式」两个下拉: 窄屏下各占一行, 宽屏才并排(并排时文字被截成「全校名单（不选…」)', () => {
    setup()
    const row = document.getElementById('autopilot-class')?.closest('div.grid')
    expect(row?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['grid', 'grid-cols-1', 'md:grid-cols-2']),
    )
    expect(row?.className.split(/\s+/)).not.toContain('grid-cols-2')
  })

  it('考试卷: 选作业文件与原卷后提交, 桌面上送出的是路径', async () => {
    const { onRun } = setup()
    await pickHomework(['C:/tmp/a.jpg', 'C:/tmp/b.pdf'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.change(screen.getByLabelText('班级'), { target: { value: 'c1' } })
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun).toHaveBeenCalledTimes(1)
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({
      kind: 'exam',
      sampleRefs: [{ path: 'C:/tmp/原卷.pdf' }],
      homeworkRefs: [{ path: 'C:/tmp/a.jpg' }, { path: 'C:/tmp/b.pdf' }],
      className: '九班',
      gradingStrategy: 'standard',
      extremeConfirmed: false,
    })
    expect((onRun.mock.calls[0]?.[0] as Record<string, unknown>).homeworkBrief).toBeUndefined()
  })
})

describe('AutopilotDialog — 文件夹与日常作业', () => {
  it('选文件夹: 文件夹排在前、文件排在后一起送出; 摘要里看得到选了文件夹', async () => {
    const { onRun } = setup()
    await pickHomework(['C:/tmp/a.jpg'])
    pickFolderMock.mockResolvedValueOnce('D:/作业/九班')
    fireEvent.click(screen.getByRole('button', { name: '选文件夹' }))
    await waitFor(() => expect(screen.getByTestId('autopilot-homework-summary').textContent).toContain('已选文件夹'))
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({
      homeworkRefs: [{ path: 'D:/作业/九班' }, { path: 'C:/tmp/a.jpg' }],
    })
  })

  it('选文件夹后取消: 不算选了作业', async () => {
    const { onRun } = setup()
    fireEvent.click(screen.getByRole('button', { name: '选文件夹' }))
    await waitFor(() => expect(pickFolderMock).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    expect(screen.getByTestId('autopilot-failure').textContent).toContain('请先选择学生作业')
    expect(onRun).not.toHaveBeenCalled()
  })

  it('日常作业: 不选原卷也能交, 批改模式缺省快改, 作业要求去空白后送出; 任务名跟着换(教师没改过)', async () => {
    const { onRun } = setup()
    const examName = nameInput().value
    fireEvent.click(screen.getByLabelText('日常作业'))
    expect(nameInput().value.length).toBeGreaterThan(0)
    expect(nameInput().value).not.toBe(examName)
    await pickHomework(['C:/tmp/a.jpg'])
    fireEvent.change(screen.getByLabelText('作业要求（选填）'), { target: { value: '  课本第 12 页 1–5 题 ' } })
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({
      kind: 'homework',
      sampleRefs: [],
      homeworkRefs: [{ path: 'C:/tmp/a.jpg' }],
      homeworkBrief: '课本第 12 页 1–5 题',
      gradingStrategy: 'fast',
    })
    // 日常作业的收尾说明: 不提发布成绩
    expect(screen.getByText(/不发布成绩/)).toBeTruthy()
  })

  it('教师改过任务名后切任务类型: 不替他改名; 自己选过批改模式后切类型: 不替他改档位', async () => {
    const { onRun } = setup()
    fireEvent.change(nameInput(), { target: { value: '我的名字' } })
    fireEvent.change(screen.getByLabelText('批改模式'), { target: { value: 'dual' } })
    fireEvent.click(screen.getByLabelText('日常作业'))
    expect(nameInput().value).toBe('我的名字')
    expect((screen.getByLabelText('批改模式') as HTMLSelectElement).value).toBe('dual')
    expect(onRun).not.toHaveBeenCalled()
  })
})

describe('AutopilotDialog — 极致 AI 模式的费用确认', () => {
  it('选极致先弹费用确认; 取消则档位不变, 提交不带 extremeConfirmed', async () => {
    const { onRun } = setup()
    fireEvent.change(screen.getByLabelText('批改模式'), { target: { value: 'extreme' } })
    expect((screen.getByLabelText('批改模式') as HTMLSelectElement).value).toBe('standard')
    await screen.findByText('启用极致 AI 模式？')
    // 弹层自己的「取消」也在页面上: 确认框是后渲染的, 取最后一个
    fireEvent.click(screen.getAllByText('取消').at(-1) as HTMLElement)
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({ gradingStrategy: 'standard', extremeConfirmed: false })
  })

  it('确认启用后: 提交带 extreme + extremeConfirmed', async () => {
    const { onRun } = setup()
    fireEvent.change(screen.getByLabelText('批改模式'), { target: { value: 'extreme' } })
    fireEvent.click(await screen.findByText('确认启用'))
    expect((screen.getByLabelText('批改模式') as HTMLSelectElement).value).toBe('extreme')
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({ gradingStrategy: 'extreme', extremeConfirmed: true })
  })
})

describe('AutopilotDialog — 提交之后', () => {
  it('任务没建(输入有问题): 留在表单, 错误显示在弹层里', async () => {
    const { onRun, onClose } = setup()
    onRun.mockResolvedValueOnce({ status: 'failed', error: '找不到文件或文件夹: C:/nope' })
    await pickHomework(['C:/nope'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('找不到文件或文件夹: C:/nope')
    expect(screen.getByRole('button', { name: '开始' })).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('建好后某一步没走完: 说停在哪一步、原因与下一步; 「打开任务」选中任务并关弹层', async () => {
    const { onOpenTask, onClose } = setup({
      ok: false,
      taskId: 't9',
      taskName: 'x',
      stage: 'identify',
      error: '模型超时',
      hint: 'h',
    })
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('任务建好了，但有一步没走完')
    expect(screen.getByText('停在：认卷面姓名')).toBeTruthy()
    expect(screen.getByTestId('autopilot-stopped-error').textContent).toBe('模型超时')
    expect(screen.getByText(/点「开始 AI 批改」/)).toBeTruthy()
    fireEvent.click(screen.getByTestId('autopilot-open-task'))
    expect(onOpenTask).toHaveBeenCalledWith('t9')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('走完了: 导入/认出/没认出的份数; 「打开任务」选中任务并关弹层', async () => {
    const { onOpenTask, onClose } = setup()
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    const summary = await screen.findByTestId('autopilot-started-summary')
    expect(summary.textContent).toContain('导入了 40 份作业，认出 38 份')
    expect(summary.textContent).toContain('还有 2 份没认出是谁的')
    fireEvent.click(screen.getByTestId('autopilot-open-task'))
    expect(onOpenTask).toHaveBeenCalledWith('t1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('没开始批改(比如花名册为空): 说任务已建好、还没开始, 引导去任务里归组', async () => {
    setup({ ...STARTED, gradingStarted: false, papers: 40, assigned: 0, unresolved: 40 })
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('任务已经建好')
    expect(screen.getByText(/归组好试卷后点「开始 AI 批改」/)).toBeTruthy()
    expect(screen.queryByText(/批完会通知你/)).toBeNull()
  })

  it('弹层还开着时批完汇报到了: 换成结果卡(标题、清单、那段话)', async () => {
    setup()
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    useGradingCompletionStore.getState().record({
      taskId: 't1',
      taskName: '九班专题',
      kind: 'exam',
      status: 'review',
      gradedCount: 38,
      failedCount: 0,
      aborted: false,
      published: false,
      heldBack: true,
      attention: {
        unrecognized: [{ paperId: 'p-1', name: '张五', number: '', candidates: ['张三'] }],
        failed: 0,
        lowConfidence: 0,
        disputed: 0,
        total: 1,
      },
      summary: '整体不错。',
    })
    const result = await screen.findByTestId('autopilot-result')
    expect(result.textContent).toContain('批完了，1 份需要你看 — 九班专题')
    expect(result.textContent).toContain('没认出的卷：卷面写着「张五」，名单里可能是：张三')
    expect(result.textContent).toContain('整体不错。')
    expect(screen.queryByText('已经开始批改')).toBeNull()
  })

  it('别的任务的批完汇报不影响这个弹层(对照: 自己任务的汇报到了才换卡)', async () => {
    setup()
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    // 包在 act 里: 订阅触发的重渲染在 act 退出前一定跑完, 下面两条「没换卡」才不是趁它还没跑
    act(() => {
      useGradingCompletionStore.getState().record({
        taskId: 'other',
        taskName: '别的任务',
        kind: 'exam',
        status: 'published',
        gradedCount: 1,
        failedCount: 0,
        aborted: false,
        published: true,
        heldBack: false,
        attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
      })
    })
    expect(screen.getByText('已经开始批改')).toBeTruthy()
    expect(screen.queryByTestId('autopilot-result')).toBeNull()
    // 对照: 同一个订阅收到自己任务的汇报会换卡 —— 上面两条不是因为订阅根本没通
    useGradingCompletionStore.getState().record({
      taskId: 't1',
      taskName: '九班专题',
      kind: 'exam',
      status: 'published',
      gradedCount: 40,
      failedCount: 0,
      aborted: false,
      published: true,
      heldBack: false,
      attention: { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 },
    })
    expect(await screen.findByTestId('autopilot-result')).toBeTruthy()
  })
})

describe('AutopilotDialog — 整理期间点了「在后台继续」', () => {
  /** 回执先攥在手里, 等用例说放再放(跑起来之前拿不到, 所以经对象转交) */
  function setupPending() {
    const receipt: { resolve?: (r: AutopilotRunResult) => void } = {}
    const onRun = vi.fn(
      (_input: unknown) => new Promise<AutopilotRunResult>((res) => (receipt.resolve = res)),
    )
    const onClose = vi.fn()
    const view = render(
      <AutopilotDialog
        classOptions={[]}
        running={false}
        onClose={onClose}
        onRun={onRun}
        onOpenTask={vi.fn()}
      />,
    )
    const release = (r: AutopilotRunResult) => {
      if (!receipt.resolve) throw new Error('onRun 还没被调用')
      receipt.resolve(r)
    }
    return { release, onClose, ...view }
  }

  /** 选好作业与原卷; 返回提交那一刻的任务名(跑起来之后表单就不在了) */
  async function fillForm() {
    await pickHomework(['C:/tmp/a.jpg'])
    await pickSamples(['C:/tmp/原卷.pdf'])
    return nameInput().value
  }

  async function startRun() {
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByTestId('autopilot-running')
  }

  /** 点「在后台继续」: 页面把弹层卸载 */
  function closeInBackground(onClose: () => void, unmount: () => void) {
    fireEvent.click(screen.getByRole('button', { name: '在后台继续' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
  }

  it('之后停在半路: 进通知中心(说停在哪一步、原因), 点开直达那个任务', async () => {
    const { release, onClose, unmount } = setupPending()
    const taskName = await fillForm()
    await startRun()
    closeInBackground(onClose, unmount)
    release({
      status: 'outcome',
      outcome: { ok: false, taskId: 't9', taskName: 'x', stage: 'import', error: '磁盘满了', hint: 'h' },
    })
    await waitFor(() => expect(useNotificationStore.getState().notifications).toHaveLength(1))
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      source: 'grading',
      level: 'warning',
      title: `任务建好了，但有一步没走完 — ${taskName}`,
      message: '停在：导入学生作业。磁盘满了',
      target: '/grading?task_id=t9',
    })
  })

  it('之后任务没建成: 错误通知带原因, 没有跳转目标', async () => {
    const { release, onClose, unmount } = setupPending()
    const taskName = await fillForm()
    await startRun()
    closeInBackground(onClose, unmount)
    release({ status: 'failed', error: '找不到文件或文件夹: C:/tmp/a.jpg' })
    await waitFor(() => expect(useNotificationStore.getState().notifications).toHaveLength(1))
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      source: 'grading',
      level: 'error',
      title: `没能交给 AI — ${taskName}`,
      message: '找不到文件或文件夹: C:/tmp/a.jpg',
    })
  })

  it('之后没开始批改(花名册为空): 提醒去任务里归组; 开始批改了: 成功通知', async () => {
    const first = setupPending()
    const taskName = await fillForm()
    await startRun()
    closeInBackground(first.onClose, first.unmount)
    first.release({ status: 'outcome', outcome: { ...STARTED, gradingStarted: false, assigned: 0, unresolved: 40 } })
    await waitFor(() => expect(useNotificationStore.getState().notifications).toHaveLength(1))
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      level: 'warning',
      title: `任务建好了，还没开始批改 — ${taskName}`,
      target: '/grading?task_id=t1',
    })

    const second = setupPending()
    await fillForm()
    await startRun()
    closeInBackground(second.onClose, second.unmount)
    second.release({ status: 'outcome', outcome: STARTED })
    await waitFor(() => expect(useNotificationStore.getState().notifications).toHaveLength(2))
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      level: 'success',
      title: `已经开始批改 — ${taskName}`,
      message: '导入了 40 份作业，认出 38 份，还有 2 份没认出是谁的（批完后会列在「需要你处理」里）',
      target: '/grading?task_id=t1',
    })
  })

  it('弹层还开着: 回执显示在弹层里, 不进通知中心', async () => {
    const { release } = setupPending()
    await fillForm()
    await startRun()
    release({ status: 'outcome', outcome: { ok: false, taskId: 't9', taskName: 'x', stage: 'import', error: '磁盘满了', hint: 'h' } })
    await screen.findByText('任务建好了，但有一步没走完')
    expect(useNotificationStore.getState().notifications).toHaveLength(0)
  })
})

describe('AutopilotDialog — 桌面主窗口(也走 Web 桥, 但持有 native-device 能力)', () => {
  beforeEach(() => {
    setWebUiRuntime(true)
    setWebUiCapabilities(['native-device'])
  })

  it('能力位还没到的时候先不显示(到了再出现), 不闪一下主机框', async () => {
    setWebUiCapabilities([])
    setup()
    expect(screen.queryByRole('button', { name: '选文件夹' })).toBeNull()
    act(() => setWebUiCapabilities(['native-device']))
    expect(screen.getByRole('button', { name: '选文件夹' })).toBeTruthy()
  })

  it('有「选文件夹」: 文件夹按主机路径送出, 选出来的文件仍是上传得到的 fileId', async () => {
    const { onRun } = setup()
    await pickHomework(['file-id-1'])
    pickFolderMock.mockResolvedValueOnce('D:/作业/九班')
    fireEvent.click(screen.getByRole('button', { name: '选文件夹' }))
    await waitFor(() =>
      expect(screen.getByTestId('autopilot-homework-summary').textContent).toContain('已选文件夹'),
    )
    fireEvent.click(screen.getByLabelText('日常作业'))
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({
      homeworkRefs: [{ path: 'D:/作业/九班' }, { fileId: 'file-id-1' }],
      sampleRefs: [],
    })
  })
})

describe('AutopilotDialog — 手机(网页版)', () => {
  beforeEach(() => {
    setWebUiRuntime(true)
  })

  it('没有「选文件夹」; 选出来的文件以 fileId 送出', async () => {
    const { onRun } = setup()
    expect(screen.queryByRole('button', { name: '选文件夹' })).toBeNull()
    fireEvent.click(screen.getByLabelText('日常作业'))
    await pickHomework(['file-id-1', 'file-id-2'])
    fireEvent.click(screen.getByRole('button', { name: '开始' }))
    await screen.findByText('已经开始批改')
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({
      homeworkRefs: [{ fileId: 'file-id-1' }, { fileId: 'file-id-2' }],
    })
  })
})

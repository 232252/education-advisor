// =============================================================
// grading-completion-text — 批完汇报在页面上的文字
// 契约:
//   - 通知中心那一条: 标题与级别按汇报载荷拼(没能开始/中止/没批出/需要你看/已发布/等复核);
//   - 汇报卡第一句: 被拦下没发布的说「先不发布」, 其余按任务状态与需要处理的卷数;
//   - 清单: 没认出的卷逐份列出卷面读到的姓名、编号与候选名, 其余三类按份数;
//   - 一键全包的回执: 弹层还开着时弹层自己说; 关了(「在后台继续」)才改送通知中心。
// =============================================================

import type { GradingAutopilotOutcome } from '@shared/api/grading'
import type { GradingCompletedEvent, GradingTask } from '@shared/types'
import { describe, expect, it } from 'vitest'
import {
  autopilotReceiptNotification,
  gradingAttentionLines,
  gradingCompletionHeadline,
  gradingCompletionNotification,
} from '../../../../src/renderer/lib/grading-completion-text'

const NONE = { unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 }

const eventOf = (extra: Partial<GradingCompletedEvent>): GradingCompletedEvent => ({
  taskId: 't1',
  taskName: '九班专题',
  kind: 'exam',
  status: 'review',
  gradedCount: 28,
  failedCount: 0,
  aborted: false,
  published: false,
  heldBack: false,
  attention: NONE,
  ...extra,
})

function taskOf(papers: unknown, extra: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 't1',
    name: '九班专题',
    semester: 's',
    status: 'review',
    rubric: [],
    papers,
    createdAt: '',
    updatedAt: '',
    ...extra,
  } as GradingTask
}

describe('gradingCompletionNotification — 通知中心那一条', () => {
  it('没能开始批改: 错误级别, 标题带任务名, 详情是原因', () => {
    expect(gradingCompletionNotification(eventOf({ error: '模型没拟出标准', gradedCount: 0 }))).toEqual({
      level: 'error',
      title: '批改没能开始 — 九班专题',
      message: '模型没拟出标准',
    })
  })

  it('中止: 提醒级别; 没批出结果: 错误级别', () => {
    expect(gradingCompletionNotification(eventOf({ aborted: true, gradedCount: 2 }))).toEqual({
      level: 'warning',
      title: '批改已中止 — 九班专题',
    })
    expect(gradingCompletionNotification(eventOf({ gradedCount: 0, failedCount: 2 }))).toEqual({
      level: 'error',
      title: '没有批出结果 — 九班专题',
    })
  })

  it('有需要你看的卷: 提醒级别, 标题带份数, 详情是那段话', () => {
    const event = eventOf({
      heldBack: true,
      attention: { ...NONE, failed: 3, total: 3 },
      summary: '整体不错,第 1 题要多讲。',
    })
    expect(gradingCompletionNotification(event)).toEqual({
      level: 'warning',
      title: '批完了，3 份需要你看 — 九班专题',
      message: '整体不错,第 1 题要多讲。',
    })
    // 只有一份也算「有」: 门槛是有, 不是多于一份
    expect(
      gradingCompletionNotification(eventOf({ attention: { ...NONE, disputed: 1, total: 1 } })).title,
    ).toBe('批完了，1 份需要你看 — 九班专题')
  })

  it('全都批好: 已发布与等你复核都是成功级别; 没有那段话就不带详情', () => {
    expect(gradingCompletionNotification(eventOf({ published: true }))).toEqual({
      level: 'success',
      title: '批完了，成绩已发布 — 九班专题',
    })
    expect(gradingCompletionNotification(eventOf({}))).toEqual({
      level: 'success',
      title: '批完了，等你复核 — 九班专题',
    })
  })
})

describe('gradingCompletionHeadline — 汇报卡第一句', () => {
  const gradedPaper = { id: 'p-1', studentName: '张三', status: 'graded', files: [] }
  const failedPaper = { id: 'p-1', studentName: '张三', status: 'failed', files: [] }
  const unassignedPaper = {
    id: 'p-1',
    studentName: null,
    status: 'unassigned',
    files: [{ name: 'a.jpg' }],
    identity: { name: '', number: '', candidates: [], readAt: '' },
  }

  // 与通知中心那一条同口径: 这三种都不是「批完了」
  it('这一次没能开始 / 被中止 / 一份都没批出来: 先说这个, 不说批完了', () => {
    expect(
      gradingCompletionHeadline(
        taskOf([unassignedPaper], { status: 'ready' }),
        eventOf({ status: 'ready', gradedCount: 0, error: '拟定输出不是有效 JSON' }),
      ),
    ).toEqual({ level: 'error', text: '批改没能开始' })
    expect(gradingCompletionHeadline(taskOf([gradedPaper]), eventOf({ aborted: true, gradedCount: 1 }))).toEqual({
      level: 'warning',
      text: '批改已中止：已批 1 份',
    })
    // 一份都没批出来(比如全失败): 说没有批出结果; 被拦下也不改变这句
    expect(
      gradingCompletionHeadline(
        taskOf([failedPaper]),
        eventOf({ gradedCount: 0, failedCount: 1, heldBack: true, attention: { ...NONE, failed: 1, total: 1 } }),
      ),
    ).toEqual({ level: 'error', text: '没有批出结果' })
  })

  it('被拦下没发布: 说有几份需要你看、先不发布', () => {
    expect(gradingCompletionHeadline(taskOf([unassignedPaper]), eventOf({ heldBack: true }))).toEqual({
      level: 'warning',
      text: '批完了：有 1 份需要你看，先不发布',
    })
    // 换页回来没有这一次的汇报: 同一个任务不说「先不发布」
    expect(gradingCompletionHeadline(taskOf([unassignedPaper]))).toEqual({
      level: 'warning',
      text: '批完了：有 1 份需要你看',
    })
  })

  it('已发布 / 还有要处理的卷 / 考试卷全部批好 / 日常作业全部批好', () => {
    expect(gradingCompletionHeadline(taskOf([gradedPaper], { status: 'published' }))).toEqual({
      level: 'success',
      text: '批完了，成绩已发布',
    })
    expect(gradingCompletionHeadline(taskOf([failedPaper]))).toEqual({
      level: 'warning',
      text: '批完了：有 1 份需要你看',
    })
    expect(gradingCompletionHeadline(taskOf([gradedPaper]))).toEqual({
      level: 'success',
      text: '批完了，全部批好，等你复核',
    })
    expect(gradingCompletionHeadline(taskOf([gradedPaper], { kind: 'homework' }))).toEqual({
      level: 'success',
      text: '批完了，全部批好',
    })
  })
})

describe('gradingAttentionLines — 「需要你处理」清单', () => {
  it('没有任何一类: 空数组', () => {
    expect(gradingAttentionLines(NONE)).toEqual([])
  })

  it('没认出的卷逐份列: 卷面姓名、编号、候选名;读不出姓名、没有候选各有各的说法', () => {
    expect(
      gradingAttentionLines({
        unrecognized: [
          { paperId: 'p-1', name: '张五', number: '12', candidates: ['张三', '张四'] },
          { paperId: 'p-2', name: '', number: '', candidates: [] },
          { paperId: 'p-3', name: '王五', number: '', candidates: [] },
        ],
        failed: 0,
        lowConfidence: 0,
        disputed: 0,
        total: 3,
      }),
    ).toEqual([
      '没认出的卷：卷面写着「张五」，编号 12，名单里可能是：张三、张四',
      '没认出的卷：没读出姓名，名单里没有对得上的',
      '没认出的卷：卷面写着「王五」，名单里没有对得上的',
    ])
  })

  it('其余三类按份数, 顺序固定在没认出的卷之后; 只有一份的也算', () => {
    expect(
      gradingAttentionLines({
        unrecognized: [{ paperId: 'p-1', name: '张五', number: '', candidates: [] }],
        failed: 2,
        lowConfidence: 1,
        disputed: 1,
        total: 5,
      }),
    ).toEqual([
      '没认出的卷：卷面写着「张五」，名单里没有对得上的',
      '2 份批改失败：可以点「重试失败试卷」',
      '1 份有 AI 把握低的题：建议看一眼',
      '1 份双评分歧：等你仲裁',
    ])
  })
})

describe('autopilotReceiptNotification — 弹层已经关了, 回执改送通知中心', () => {
  /** 各步的中文名由弹层按字典取, 这里只看它有没有被用上 */
  const stageLabel = (stage: string) => `【${stage}】`
  const started: GradingAutopilotOutcome = {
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

  it('任务没建: 错误级别, 详情是原因, 没有跳转目标', () => {
    expect(
      autopilotReceiptNotification(
        { status: 'failed', error: '找不到文件或文件夹: C:/nope' },
        '周测',
        stageLabel,
      ),
    ).toEqual({
      level: 'error',
      title: '没能交给 AI — 周测',
      message: '找不到文件或文件夹: C:/nope',
    })
  })

  it('建好后停在半路: 提醒级别, 说停在哪一步与原因, 点开直达那个任务(任务号照常编码)', () => {
    expect(
      autopilotReceiptNotification(
        {
          status: 'outcome',
          outcome: { ok: false, taskId: 't 1/&', taskName: 'x', stage: 'import', error: '磁盘满了', hint: 'h' },
        },
        '周测',
        stageLabel,
      ),
    ).toEqual({
      level: 'warning',
      title: '任务建好了，但有一步没走完 — 周测',
      message: '停在：【import】。磁盘满了',
      target: '/grading?task_id=t%201%2F%26',
    })
  })

  it('建好了但没开始批改(花名册为空): 提醒级别, 引导去任务里归组', () => {
    expect(
      autopilotReceiptNotification(
        { status: 'outcome', outcome: { ...started, gradingStarted: false, assigned: 0, unresolved: 40 } },
        '周测',
        stageLabel,
      ),
    ).toEqual({
      level: 'warning',
      title: '任务建好了，还没开始批改 — 周测',
      message: '还没开始批改：打开任务，归组好试卷后点「开始 AI 批改」',
      target: '/grading?task_id=t1',
    })
  })

  it('已经开始批改: 成功级别, 详情是导入 / 认出 / 没认出的份数, 点开直达那个任务', () => {
    expect(autopilotReceiptNotification({ status: 'outcome', outcome: started }, '周测', stageLabel)).toEqual({
      level: 'success',
      title: '已经开始批改 — 周测',
      message: '导入了 40 份作业，认出 38 份，还有 2 份没认出是谁的（批完后会列在「需要你处理」里）',
      target: '/grading?task_id=t1',
    })
    // 全认出: 不带「还有几份没认出」那半句; 只有一份没认出也要说
    const of = (assigned: number, unresolved: number) =>
      autopilotReceiptNotification(
        { status: 'outcome', outcome: { ...started, papers: 40, assigned, unresolved } },
        '周测',
        stageLabel,
      ).message
    expect(of(40, 0)).toBe('导入了 40 份作业，认出 40 份')
    expect(of(39, 1)).toBe('导入了 40 份作业，认出 39 份，还有 1 份没认出是谁的（批完后会列在「需要你处理」里）')
  })
})

// =============================================================
// Summary Export 测试 — 成绩汇总 CSV(纯函数 buildSummaryCsv)
// 覆盖: \uFEFF BOM / 列结构 / 逐题与总分 effectiveQuestionScore 同口径
//       (教师覆盖优先) / skipped 卷不进学生行 / 统计块(平均/最高/最低
//       /中位数+分数段人数) / RFC 4180 转义。
// =============================================================

import { describe, expect, it } from 'vitest'
import type { GradingPaper, GradingTask } from '../../src/shared/types'
import { buildSummaryCsv, medianOf } from '../../src/main/services/grading/summary-export'

const RUBRIC = [
  { id: 'q-1', title: '选择题', fullMark: 30, order: 1 },
  { id: 'q-2', title: '计算题', fullMark: 20, order: 2 },
]

function paperOf(
  id: string,
  studentName: string | null,
  scores: Array<number | null>,
  opts?: { overallComment?: string; review?: GradingPaper['review'] },
): GradingPaper {
  return {
    id,
    studentName,
    files: [],
    uploadedAt: '2026-01-01T00:00:00Z',
    status: 'graded',
    ai: {
      questions: scores
        .map((s, i) => (s === null ? null : { questionId: `q-${i + 1}`, score: s }))
        .filter((q): q is { questionId: string; score: number } => q !== null),
      totalScore: scores.reduce<number>((sum, s) => sum + (s ?? 0), 0),
      model: { provider: 'p', model: 'm' },
      finishedAt: '2026-01-01T00:00:00Z',
    },
    ...(opts?.review ? { review: opts.review } : {}),
  }
}

function taskOf(papers: GradingPaper[]): GradingTask {
  return {
    id: 't-1',
    name: '九班专题一',
    semester: '2026 上',
    status: 'review',
    rubric: RUBRIC,
    papers,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

describe('buildSummaryCsv — 结构与口径', () => {
  const task = taskOf([
    paperOf('p-1', '张三', [28, 15], {
      review: { questions: {}, overallComment: '进步明显，注意验算', reviewedAt: '' },
    }),
    paperOf('p-2', '李四', [30, 20]),
    // 覆盖优先: q-1 教师改 25
    paperOf('p-3', '王五', [28, 18], {
      review: { questions: { 'q-1': { score: 25 } }, reviewedAt: '' },
    }),
  ])
  const csv = buildSummaryCsv(task)

  it('utf-8-sig: \\uFEFF 开头; 表头 = 序号|姓名|逐题|总分|缺题数|批语', () => {
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const firstLine = csv.split('\r\n')[0] ?? ''
    expect(firstLine).toBe('\uFEFF序号,姓名,1.选择题,2.计算题,总分,缺题数,批语')
  })

  it('逐题/总分与 effectiveQuestionScore 同口径(教师覆盖优先);序号连续', () => {
    const lines = csv.split('\r\n')
    expect(lines[1]).toBe('1,张三,28,15,43,0,进步明显，注意验算')
    expect(lines[2]).toBe('2,李四,30,20,50,0,')
    expect(lines[3]).toBe('3,王五,25,18,43,0,') // q-1 覆盖 25 生效
  })

  it('统计块: 共 N 人 + 平均/最高/最低/中位数 + 分数段人数(互斥)', () => {
    const stat = csv.split('\r\n').filter((l) => l.length > 0)
    expect(stat).toContain('统计,共 3 人')
    expect(stat).toContain('平均分,45.33') // (43+50+43)/3
    expect(stat).toContain('最高分,50')
    expect(stat).toContain('最低分,43')
    expect(stat).toContain('中位数,43')
    // 满分 50: 50/50=100% 优秀;43/50=86% 良好 ×2
    expect(stat).toContain('优秀(≥90%),1')
    expect(stat).toContain('良好(80%~90%),2')
    expect(stat).toContain('中等(70%~80%),0')
    expect(stat).toContain('及格(60%~70%),0')
    expect(stat).toContain('不及格(<60%),0')
  })

  it('skipped 卷不进学生行: 未归组/未批改/分数不完整都不出现', () => {
    const withSkipped = taskOf([
      paperOf('p-1', '张三', [28, 15]),
      paperOf('p-2', null, [30, 20]), // 未归组
      { ...paperOf('p-3', '李四', [30, 20]), ai: undefined, status: 'pending' }, // 未批改
      paperOf('p-4', '王五', [30, null]), // 分数不完整(q-2 缺)
      paperOf('p-5', '张三', [10, 10]), // 同学生第二份 → 跳过
    ])
    const lines = buildSummaryCsv(withSkipped).split('\r\n')
    expect(lines[1]).toBe('1,张三,28,15,43,0,')
    expect(lines[3]).toContain('统计') // lines[2] 是隔开统计块的空行
    expect(lines.some((l) => l.startsWith('2,'))).toBe(false)
    expect(lines.some((l) => l.includes('王五'))).toBe(false)
    expect(lines.some((l) => l.includes('李四'))).toBe(false)
    expect(lines).toContain('统计,共 1 人')
  })

  it('批语含逗号/引号时 RFC 4180 转义;分数 round 到 2 位', () => {
    const withComma = taskOf([
      paperOf('p-1', '张三', [28.333333, 15], {
        review: { questions: {}, overallComment: '认真,但"粗心"', reviewedAt: '' },
      }),
    ])
    const lines = buildSummaryCsv(withComma).split('\r\n')
    expect(lines[1]).toBe('1,张三,28.33,15,43.33,0,"认真,但""粗心"""')
  })

  // 防呆: 姓名/批语以 = + - @ 开头时,Excel 打开会把单元格当公式执行
  // (CSV 注入,如 =HYPERLINK 钓鱼 / =cmd 执行)。必须前置单引号中和。
  it.each([
    ['=1+1', "'=1+1"],
    ['+1+1', "'+1+1"],
    ['-1+1', "'-1+1"],
    ['@SUM(A1)', "'@SUM(A1)"],
  ])('公式前缀姓名 %j 被中和为 %j', (name, safe) => {
    const csv = buildSummaryCsv(taskOf([paperOf('p-1', name, [28, 15])]))
    const line = csv.split('\r\n')[1] ?? ''
    expect(line.startsWith(`1,${safe},`)).toBe(true)
  })

  it('公式前缀批语同样被中和;正常姓名不受影响', () => {
    const csv = buildSummaryCsv(
      taskOf([
        paperOf('p-1', '张三', [28, 15], {
          review: { questions: {}, overallComment: '=HYPERLINK("http://evil")', reviewedAt: '' },
        }),
      ]),
    )
    const line = csv.split('\r\n')[1] ?? ''
    expect(line).toContain("'=HYPERLINK")
    expect(line.startsWith('1,张三,')).toBe(true)
  })

  it('负数分数不受公式中和误伤(数值列保持原样)', () => {
    const csv = buildSummaryCsv(
      taskOf([
        paperOf('p-1', '张三', [28, 15], {
          review: { questions: { 'q-1': { score: -2 } }, reviewedAt: '' },
        }),
      ]),
    )
    const line = csv.split('\r\n')[1] ?? ''
    expect(line).toBe('1,张三,-2,15,13,0,')
  })
})

describe('medianOf', () => {
  it('奇数取中间;偶数取中间两数均值;空 → null', () => {
    expect(medianOf([3, 1, 2])).toBe(2)
    expect(medianOf([1, 2, 3, 4])).toBe(2.5)
    expect(medianOf([10])).toBe(10)
    expect(medianOf([])).toBeNull()
  })
})

describe('buildSummaryCsv — 日常作业', () => {
  /** 没有 AI 结果的卷(未归组 / 批改失败) */
  function plainPaper(id: string, studentName: string | null, status: GradingPaper['status']): GradingPaper {
    return {
      id,
      studentName,
      files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
      uploadedAt: '2026-01-01T00:00:00Z',
      status,
    }
  }
  function homeworkOf(notes?: string): GradingTask {
    const task = taskOf([
      paperOf('p-1', '张三', [30, 12]),
      paperOf('p-2', '李四', [0, 20]),
      paperOf('p-3', '王五', [30, 20]),
    ])
    // 已交 = 有归属且有扫描件;本文件的 paperOf 不带文件,这里补上
    for (const paper of task.papers) paper.files = plainPaper(paper.id, paper.studentName, 'graded').files
    task.kind = 'homework'
    if (notes) task.homeworkNotes = notes
    return task
  }
  const ROSTER = ['张三', '李四', '王五', '赵六', '钱七']

  it('考试卷的导出不受影响: 传不传名单都和以前逐字相同', () => {
    const task = taskOf([paperOf('p-1', '张三', [28, 15])])
    expect(buildSummaryCsv(task, { rosterNames: ROSTER })).toBe(buildSummaryCsv(task))
    expect(buildSummaryCsv(task)).toContain('分数段')
    expect(buildSummaryCsv(task)).not.toContain('作业汇总')
  })

  it('逐题表与统计照旧,后面追加 作业汇总 / 按题情况 / 订正清单 / 讲评建议', () => {
    const csv = buildSummaryCsv(homeworkOf('第 2 题单位换算要多讲。'), { rosterNames: ROSTER })
    expect(csv.startsWith('\uFEFF序号,姓名,1.选择题,2.计算题,总分,缺题数,批语')).toBe(true)
    expect(csv).toContain('1,张三,30,12,42,0,')
    const lines = csv.split('\r\n')
    expect(lines).toContain('作业汇总')
    expect(lines).toContain('已交,3 人,张三、李四、王五')
    expect(lines).toContain('未交,2 人,赵六、钱七')
    expect(lines).toContain('讲评建议,第 2 题单位换算要多讲。')
    // 按题: 序号,题目,满分,已批份数,没得满分人数,其中0分人数,没得满分比例
    expect(lines).toContain('1,选择题,30,3,1,1,33.3%')
    expect(lines).toContain('2,计算题,20,3,1,0,33.3%')
    expect(lines).toContain('张三,计算题')
    expect(lines).toContain('李四,选择题')
    // 王五全对,不在订正清单里
    expect(lines.filter((line) => line.startsWith('王五'))).toEqual([])
  })

  it('没给名单时未交写「未统计(没有名单)」; 名单里都交了才写「无」', () => {
    const noRoster = buildSummaryCsv(homeworkOf(), { rosterNames: [] }).split('\r\n')
    expect(noRoster).toContain('未交,未统计(没有名单)')
    expect(noRoster).not.toContain('未交,无')
    const allIn = buildSummaryCsv(homeworkOf(), { rosterNames: ['张三', '李四', '王五'] }).split('\r\n')
    expect(allIn).toContain('未交,无')
    expect(allIn).toContain('已交,3 人,张三、李四、王五')
  })

  it('一份都还没批时订正清单写「还没有批改结果」,不写「无」', () => {
    const task = homeworkOf()
    for (const paper of task.papers) {
      delete paper.ai
      paper.status = 'pending'
    }
    const lines = buildSummaryCsv(task, { rosterNames: ROSTER }).split('\r\n')
    expect(lines[lines.indexOf('订正清单') + 1]).toBe('还没有批改结果')
    // 批过且全对才是「无」(王五两题都满分)
    const allCorrect = homeworkOf()
    allCorrect.papers = [allCorrect.papers[2]!]
    const graded = buildSummaryCsv(allCorrect, { rosterNames: ROSTER }).split('\r\n')
    expect(graded[graded.indexOf('订正清单') + 1]).toBe('无')
  })

  it('认不出是谁的卷与批改失败的份数单列', () => {
    const task = homeworkOf()
    task.papers.push(plainPaper('p-4', null, 'unassigned'))
    task.papers.push(plainPaper('p-5', '孙八', 'failed'))
    const lines = buildSummaryCsv(task, { rosterNames: ROSTER }).split('\r\n')
    expect(lines).toContain('未归组,1 份')
    expect(lines).toContain('批改失败,1 份')
  })

  it('没有讲评建议时写明「还没有」; 作业不按考试分档,没有分数段', () => {
    const csv = buildSummaryCsv(homeworkOf(), { rosterNames: ROSTER })
    expect(csv).toContain('讲评建议,(还没有)')
    expect(csv).not.toContain('分数段')
  })

  it('讲评建议里的换行与引号按 CSV 规则转义,以 = 开头的名字被中和', () => {
    const task = homeworkOf('先讲第 2 题。\n"单位换算"是共性问题')
    task.papers[0]!.studentName = '=SUM(1,2)'
    const csv = buildSummaryCsv(task, { rosterNames: ['=SUM(1,2)'] })
    expect(csv).toContain('"先讲第 2 题。\n""单位换算""是共性问题"')
    expect(csv).toContain("'=SUM(1,2)")
    expect(csv).not.toContain('\n=SUM')
  })
})

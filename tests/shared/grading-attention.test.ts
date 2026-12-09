// =============================================================
// collectGradingAttention — 自动发布前「有没有需要教师处理的卷」的判据
// (主进程决定发不发布、渲染层的批完汇报卡都读它,口径只有一份)。
// 四类: 认不出的(有扫描件、没有归属) / 批改失败的 / 带「把握低」的题的 / 双评分歧的。
// =============================================================

import { describe, expect, it } from 'vitest'
import { collectGradingAttention } from '../../src/shared/grading-helpers'
import type { GradingPaper, GradingTask } from '../../src/shared/types'

function paperOf(id: string, extra: Partial<GradingPaper> = {}): GradingPaper {
  return {
    id,
    studentName: '张三',
    files: [{ name: `${id}.jpg`, storedName: `${id}.jpg`, mime: 'image/jpeg', bytes: 10 }],
    uploadedAt: '2026-12-10T00:00:00.000Z',
    status: 'graded',
    ...extra,
  }
}

function taskOf(papers: unknown): GradingTask {
  return {
    id: 't1',
    name: '九班专题',
    semester: '2026-2027-1',
    status: 'review',
    rubric: [],
    papers,
    createdAt: '',
    updatedAt: '',
  } as unknown as GradingTask
}

describe('collectGradingAttention', () => {
  it('全都批好、没有拿不准的: 四类都是空的, total 为 0', () => {
    const a = collectGradingAttention(
      taskOf([
        paperOf('p-1'),
        paperOf('p-2', { ai: { questions: [{ questionId: 'q-1', score: 9, confidence: 'high' }], totalScore: 9, model: { provider: 'p', model: 'm' }, finishedAt: '' } }),
      ]),
    )
    expect(a).toEqual({ unrecognized: [], failed: 0, lowConfidence: 0, disputed: 0, total: 0 })
  })

  it('认不出的卷: 有扫描件但没有归属,带上读到的姓名/考号与候选名', () => {
    const a = collectGradingAttention(
      taskOf([
        {
          ...paperOf('p-1'),
          studentName: null,
          status: 'unassigned',
          identity: { name: '张五', number: '12', candidates: ['张三', '张四'], readAt: '' },
        },
      ]),
    )
    expect(a.unrecognized).toEqual([
      { paperId: 'p-1', name: '张五', number: '12', candidates: ['张三', '张四'] },
    ])
    expect(a.total).toBe(1)
  })

  it('没有归属也没有扫描件的空记录不算认不出;还没读过卷面的给空串', () => {
    const a = collectGradingAttention(
      taskOf([paperOf('p-1', { studentName: null, files: [] }), paperOf('p-2', { studentName: null })]),
    )
    expect(a.unrecognized).toEqual([{ paperId: 'p-2', name: '', number: '', candidates: [] }])
    expect(a.total).toBe(1)
  })

  it('候选名里的空白项与坏值丢掉', () => {
    const a = collectGradingAttention(
      taskOf([
        {
          ...paperOf('p-1'),
          studentName: null,
          identity: { name: '张五', number: '', candidates: ['张三', '  ', 7, null], readAt: '' },
        } as unknown as GradingPaper,
      ]),
    )
    expect(a.unrecognized[0]?.candidates).toEqual(['张三'])
  })

  it('批改失败的卷单列', () => {
    const a = collectGradingAttention(taskOf([paperOf('p-1'), paperOf('p-2', { status: 'failed' })]))
    expect(a.failed).toBe(1)
    expect(a.total).toBe(1)
  })

  it('把握低的题才算,「中」与没标的都不算', () => {
    const ai = (confidence?: 'low' | 'medium' | 'high') => ({
      questions: [{ questionId: 'q-1', score: 9, ...(confidence ? { confidence } : {}) }],
      totalScore: 9,
      model: { provider: 'p', model: 'm' },
      finishedAt: '',
    })
    const a = collectGradingAttention(
      taskOf([paperOf('p-1', { ai: ai('medium') }), paperOf('p-2', { ai: ai() })]),
    )
    expect(a.lowConfidence).toBe(0)
    const b = collectGradingAttention(taskOf([paperOf('p-1', { ai: ai('low') }), paperOf('p-2', { ai: ai('low') })]))
    expect(b.lowConfidence).toBe(2)
    expect(b.total).toBe(2)
  })

  it('双评分歧的卷单列;同一份卷既把握低又分歧时 total 只算一次', () => {
    const a = collectGradingAttention(
      taskOf([
        paperOf('p-1', {
          disputedQuestions: ['q-1'],
          ai: { questions: [{ questionId: 'q-1', score: 9, confidence: 'low' }], totalScore: 9, model: { provider: 'p', model: 'm' }, finishedAt: '' },
        }),
        paperOf('p-2', { disputedQuestions: ['q-2'] }),
      ]),
    )
    expect(a.disputed).toBe(2)
    expect(a.lowConfidence).toBe(1)
    expect(a.total).toBe(2)
  })

  it('认不出与失败同时存在时逐类计数、合计不重复', () => {
    const a = collectGradingAttention(
      taskOf([
        paperOf('p-1', { studentName: null, status: 'unassigned' }),
        paperOf('p-2', { status: 'failed' }),
        paperOf('p-3'),
      ]),
    )
    expect(a.unrecognized).toHaveLength(1)
    expect(a.failed).toBe(1)
    expect(a.total).toBe(2)
  })

  it('缺 studentName 键的卷(损坏数据)与没有归属同样算认不出; 卷面姓名不是字符串时给空串', () => {
    // paperOf 缺省就是「张三」的卷: 从一份有归属的卷出发, 删掉键, 看缺键是否也被当成没有归属
    const missingKey: Record<string, unknown> = { ...paperOf('p-1') }
    delete missingKey.studentName
    const unreadable = paperOf('p-2', {
      studentName: null,
      status: 'unassigned',
      identity: { name: 7, number: {}, candidates: [], readAt: '' } as unknown as GradingPaper['identity'],
    })
    const a = collectGradingAttention(taskOf([missingKey, unreadable] as unknown as GradingPaper[]))
    expect(a.unrecognized).toEqual([
      { paperId: 'p-1', name: '', number: '', candidates: [] },
      { paperId: 'p-2', name: '', number: '', candidates: [] },
    ])
    expect(a.total).toBe(2)
  })

  it('papers 不是数组、含坏元素、questions 含坏元素时都不抛', () => {
    expect(() => collectGradingAttention(taskOf(undefined))).not.toThrow()
    expect(collectGradingAttention(taskOf([null, 3, paperOf('p-1')])).total).toBe(0)
    // papers 是个对象而不是数组: 同样不抛
    expect(collectGradingAttention(taskOf({} as never)).total).toBe(0)
    const broken = paperOf('p-1', {
      ai: { questions: [null, {}, { questionId: 'q-1', score: 1, confidence: 'low' }], totalScore: 1, model: { provider: 'p', model: 'm' }, finishedAt: '' } as unknown as GradingPaper['ai'],
    })
    expect(collectGradingAttention(taskOf([broken])).lowConfidence).toBe(1)
  })
})

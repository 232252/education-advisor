// batch 136 — CSV 注入中和漏前导空格(batch82 同型漏网)
// /^[\t\r]*[=+\-@]/ 只跳 Tab/CR;' =1+1'(0x20 前导)不中和,
// write_csv 字段为任意 agent 文本直达 Excel。契约: 字符类补空格。

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { writeCsvTool } from '../../src/main/services/files/csv-tools'
import { buildSummaryCsv } from '../../src/main/services/grading/summary-export'
import type { GradingTask } from '../../src/shared/types'

const tmpDir = path.join(
  fileTmpDir(),
  `csv-space-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('writeCsvTool — 前导空格公式中和', () => {
  it('空格前缀公式被中和(缺陷形态: 不中和直达 Excel)', async () => {
    const file = path.join(tmpDir, 'space.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name'],
      rows: [[' =1+1'], ['  =HYPERLINK("http://evil")']],
    })
    const content = await fsp.readFile(file, 'utf-8')
    expect(content).toContain("' =1+1")
    expect(content).toContain("'  =HYPERLINK")
  })

  it('Tab/CR 前缀仍中和(回归锚 batch82)', async () => {
    const file = path.join(tmpDir, 'tab.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name'],
      rows: [['\t=1+1']],
    })
    const content = await fsp.readFile(file, 'utf-8')
    expect(content).toContain("'\t=1+1")
  })

  it('正常文本不受影响(回归锚)', async () => {
    const file = path.join(tmpDir, 'plain.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name'],
      rows: [[' 张三']],
    })
    const content = await fsp.readFile(file, 'utf-8')
    expect(content).toContain(' 张三')
    expect(content).not.toContain("' 张三")
  })
})

describe('buildSummaryCsv — 姓名空格前缀公式中和', () => {
  it('空格前缀公式姓名被中和', () => {
    const task = {
      id: 't-1',
      name: '测试考',
      semester: '2026 上',
      status: 'review',
      rubric: [{ id: 'q-1', title: '选择题', fullMark: 30, order: 1 }],
      papers: [
        {
          id: 'p1',
          studentName: ' =1+1',
          files: [],
          uploadedAt: '2026-01-01T00:00:00Z',
          status: 'graded',
          ai: {
            questions: [{ questionId: 'q-1', score: 30 }],
            totalScore: 30,
            model: { provider: 'p', model: 'm' },
            finishedAt: '2026-01-01T00:00:00Z',
          },
        },
      ],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    } as unknown as GradingTask
    const csv = buildSummaryCsv(task)
    expect(csv).toContain("' =1+1")
  })
})
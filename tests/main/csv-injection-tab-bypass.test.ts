// =============================================================
// batch 82 — CSV 注入中和须防 Tab/CR 前缀绕过(安全)
// csvCell/escapeField 仅 /^[=+\-@]/ 判首字符,"\t=HYPERLINK(...)" 不中和
// 也不加引号,Excel 跳过前导 Tab 仍执行公式(OWASP 已知 0x09/0x0D 绕过)。
// 契约: 跳过前导 \t\r 后判公式前缀,命中即中和。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { writeCsvTool } from '../../src/main/services/files/csv-tools'
import { buildSummaryCsv } from '../../src/main/services/grading/summary-export'
import type { GradingTask } from '../../src/shared/types'

const tmpDir = path.join(
  fileTmpDir(),
  `csv-tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('writeCsvTool — Tab/CR 前缀公式中和', () => {
  it('Tab 前缀公式被中和(不原样输出裸公式)', async () => {
    const file = path.join(tmpDir, 'tab.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name'],
      rows: [['\t=1+1'], ['\r=HYPERLINK("http://evil")']],
    })
    const content = await fsp.readFile(file, 'utf-8')
    // 中和后公式前缀前有单引号,Excel 不再当公式执行
    expect(content).toContain("'\t=1+1")
    expect(content).toContain("'\r=HYPERLINK")
  })

  it('普通 =+-@ 仍中和,正常文本不受影响(回归锚)', async () => {
    const file = path.join(tmpDir, 'plain.csv')
    await writeCsvTool.execute('t', {
      path: file,
      headers: ['name', 'comment'],
      rows: [['=1+1', '张三']],
    })
    const content = await fsp.readFile(file, 'utf-8')
    expect(content).toContain("'=1+1")
    expect(content).toContain('张三')
    expect(content).not.toContain("'张三")
  })
})

describe('buildSummaryCsv — 姓名 Tab 前缀公式中和', () => {
  it('Tab 前缀公式姓名被中和', () => {
    const task = {
      id: 't-1',
      name: '测试考',
      semester: '2026 上',
      status: 'review',
      rubric: [{ id: 'q-1', title: '选择题', fullMark: 30, order: 1 }],
      papers: [
        {
          id: 'p1',
          studentName: '\t=1+1',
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
    expect(csv).toContain("'\t=1+1")
  })
})
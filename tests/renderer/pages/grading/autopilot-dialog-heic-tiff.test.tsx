// =============================================================
// AutopilotDialog — 选作业的框认 iPhone 原图 (HEIC) / 扫描件 (TIFF) (ADR 0026 第 6 条)
// 缺陷形态: 「完全交给 AI」的「选择文件」框里没有这两种, 选不到; 各处的清单各写一份, 加一种格式要改好几处。
// 契约: 选作业的框与试卷导入是同一份清单 (heic / heif / tif / tiff 也列在里面, 导入时转成 JPEG);
// 选出来的 HEIC / TIFF 照样算作业。
// =============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingAutopilotOutcome } from '@shared/api/grading'
import type { AutopilotRunResult } from '../../../../src/renderer/pages/Grading/hooks/useGradingData'
import { PAPER_IMPORT_EXTENSIONS } from '../../../../src/shared/image-formats'
import { setWebUiCapabilities, setWebUiRuntime } from '../../../../src/renderer/lib/runtime-env'
import { useGradingCompletionStore } from '../../../../src/renderer/stores/gradingCompletionStore'
import { useNotificationStore } from '../../../../src/renderer/stores/notificationStore'

vi.mock('../../../../src/renderer/lib/dialog', () => ({ pickFileRefs: vi.fn(), pickFolder: vi.fn() }))

import { pickFileRefs } from '../../../../src/renderer/lib/dialog'
import { AutopilotDialog } from '../../../../src/renderer/pages/Grading/components/AutopilotDialog'

const pickFileRefsMock = vi.mocked(pickFileRefs)

const STARTED: GradingAutopilotOutcome = {
  ok: true,
  taskId: 't1',
  name: 'x',
  semester: 's',
  kind: 'exam',
  rubricQuestions: 5,
  papers: 40,
  assigned: 40,
  unresolved: 0,
  merged: 0,
  duplicates: [],
  gradingStarted: true,
  autoPublish: true,
  gradingStrategy: 'standard',
  hint: 'h',
}

function setup() {
  const onRun = vi.fn(async (_input: unknown): Promise<AutopilotRunResult> => ({
    status: 'outcome',
    outcome: STARTED,
  }))
  render(
    <AutopilotDialog
      classOptions={[{ classId: 'c1', name: '九班' }]}
      running={false}
      onClose={vi.fn()}
      onRun={onRun}
      onOpenTask={vi.fn()}
    />,
  )
  return { onRun }
}

describe('AutopilotDialog — 选作业的框认 HEIC / TIFF', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setWebUiRuntime(false)
    setWebUiCapabilities([])
    useGradingCompletionStore.getState().clear()
    useNotificationStore.getState().clear()
    pickFileRefsMock.mockResolvedValue([])
  })

  it('选作业的框与试卷导入是同一份清单 (含 heic / heif / tif / tiff)', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: '选择文件' }))
    await waitFor(() => expect(pickFileRefsMock).toHaveBeenCalledTimes(1))
    expect(pickFileRefsMock.mock.calls[0]?.[0].filters?.[0]?.extensions).toEqual([
      ...PAPER_IMPORT_EXTENSIONS,
    ])
    expect([...PAPER_IMPORT_EXTENSIONS]).toEqual(
      expect.arrayContaining(['heic', 'heif', 'tif', 'tiff', 'pdf', 'zip']),
    )
  })

  it('选出来的 iPhone 原图与扫描件照样算作业: 「已选 2 个文件」', async () => {
    pickFileRefsMock.mockResolvedValueOnce([
      { name: 'IMG_5878.HEIC', path: 'C:/照片/IMG_5878.HEIC' },
      { name: '扫描件.tif', path: 'C:/扫描/扫描件.tif' },
    ])
    setup()
    fireEvent.click(screen.getByRole('button', { name: '选择文件' }))
    await waitFor(() =>
      expect(screen.getByTestId('autopilot-homework-summary').textContent).toContain('已选 2 个文件'),
    )
  })
})

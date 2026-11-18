// =============================================================
// batch 106 — 主循环 anchor 首份误选(batch68 续页兜底同型漏网)
// .find 取该生数组首份卷: 该生有旧已批卷(数组前)+新 pending 卷时,
// 续页被判 duplicates 而非并入新卷。契约: 优先选可并卷(无 AI 且
// pending/unassigned);无可并卷才落 duplicates。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingPaper, GradingTask } from '@shared/types'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const filesDir = `${tmpBase}/identify-prefer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const state: { task: null | GradingTask } = { task: null }
  const responses: Array<{ name: string; number: string }> = []
  const appendCalls: Array<[string, string]> = []
  const completeSimple = vi.fn(async () => {
    const next = responses.shift() ?? { name: '', number: '' }
    return { stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(next) }] }
  })
  const gradingService = {
    getTask: async (id: string) => {
      if (!state.task || state.task.id !== id) throw new Error(`批改任务不存在: ${id}`)
      return structuredClone(state.task)
    },
    paperFilePath: (_id: string, storedName: string) => `${filesDir}/${storedName}`,
    savePaperIdentity: async (_t: string, paperId: string, rec: unknown) => {
      const p = state.task?.papers.find((x) => x.id === paperId)
      if (p) (p as { identity?: unknown }).identity = rec
    },
    assignPaper: async (_t: string, paperId: string, name: string | null) => {
      const p = state.task?.papers.find((x) => x.id === paperId)
      if (!p) throw new Error(`试卷不存在: ${paperId}`)
      p.studentName = name && name.trim().length > 0 ? name.trim() : null
      if (p.studentName) p.status = 'pending'
    },
    appendPaperPages: async (_t: string, anchorId: string, sourceId: string) => {
      const task = state.task
      if (!task) throw new Error('批改任务不存在')
      const anchor = task.papers.find((x) => x.id === anchorId)
      const source = task.papers.find((x) => x.id === sourceId)
      if (!anchor || !source) throw new Error('试卷不存在')
      appendCalls.push([anchorId, sourceId])
      anchor.files.push(...source.files)
      task.papers.splice(task.papers.findIndex((x) => x.id === sourceId), 1)
    },
  }
  return { filesDir, state, responses, appendCalls, completeSimple, gradingService }
})

vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TEMP || '/tmp'}/identify-prefer-user` },
}))
vi.mock('@earendil-works/pi-ai/compat', () => ({ completeSimple: mocks.completeSimple }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: (...args: unknown[]) => mocks.completeSimple(...args),
  resetGradingDshRuntime: () => {},
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ models: { agentRuntime: 'pi' } }) },
}))
vi.mock('../../src/main/services/keystore-service', () => ({
  keystoreService: { getApiKey: () => undefined },
}))
vi.mock('../../src/main/services/profile-service', () => ({
  profileService: { get: async () => ({}) },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: () => ({ id: 'fake-vision', maxTokens: 4096 }),
}))
vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  resolveGradingModelIds: () => ({ providerId: 'p', modelId: 'm' }),
  isVisionModel: () => true,
  apiKeyFor: () => 'test-key',
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: mocks.gradingService,
}))

import { identifyUnassignedPapers } from '../../src/main/services/grading/identify-papers'

const TASK_ID = 'prefer-t1'

function makePaper(
  id: string,
  storedNames: string[],
  studentName: string | null = null,
  graded = false,
): GradingPaper {
  return {
    id,
    studentName,
    files: storedNames.map((n) => ({ name: n, storedName: n, mime: 'image/jpeg', bytes: 2048 })),
    uploadedAt: '2026-11-18T00:00:00Z',
    status: studentName ? (graded ? 'graded' : 'pending') : 'unassigned',
    ...(graded
      ? {
          ai: {
            questions: [],
            totalScore: 10,
            model: { provider: 'p', model: 'm' },
            finishedAt: '2026-11-18T00:00:00Z',
          },
        }
      : {}),
  } as GradingPaper
}

async function writePageJpeg(storedName: string, label: string): Promise<void> {
  const canvas = createCanvas(160, 226)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, 160, 226)
  ctx.fillStyle = '#000000'
  ctx.font = '14px sans-serif'
  ctx.fillText(label, 8, 24)
  await fsp.writeFile(path.join(mocks.filesDir, storedName), canvas.toBuffer('image/jpeg', 85))
}

beforeAll(async () => {
  await fsp.mkdir(mocks.filesDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(mocks.filesDir, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => {
  mocks.responses.length = 0
  mocks.appendCalls.length = 0
  mocks.state.task = null
})

describe('主循环 anchor — 优先可并卷', () => {
  it('该生有旧已批卷+新 pending 卷时续页并入新卷(缺陷形态: 首份已批卷判 duplicates)', async () => {
    await writePageJpeg('old-p1.jpg', '张三')
    await writePageJpeg('new-p1.jpg', '张三')
    await writePageJpeg('new-p2.jpg', '张三')
    mocks.state.task = {
      id: TASK_ID,
      name: '锚点优选',
      semester: 's',
      status: 'review',
      rubric: [],
      papers: [
        makePaper('paperOld', ['old-p1.jpg'], '张三', true),
        makePaper('paperNew', ['new-p1.jpg'], '张三'),
        makePaper('paperCont', ['new-p2.jpg']),
      ],
      createdAt: '2026-11-18T00:00:00Z',
      updatedAt: '2026-11-18T00:00:00Z',
    }
    // paperCont 识别出张三(唯一命中,已被占用)
    mocks.responses.push({ name: '张三', number: '' })
    const result = await identifyUnassignedPapers(TASK_ID, [{ name: '张三' }])
    expect(mocks.appendCalls).toEqual([['paperNew', 'paperCont']])
    expect(result.merged).toBe(1)
    expect(result.duplicates).toEqual([])
  })

  it('仅有已批卷时仍判 duplicates(回归锚)', async () => {
    await writePageJpeg('only-p1.jpg', '张三')
    await writePageJpeg('only-p2.jpg', '张三')
    mocks.state.task = {
      id: TASK_ID,
      name: '仅已批',
      semester: 's',
      status: 'review',
      rubric: [],
      papers: [
        makePaper('paperGraded', ['only-p1.jpg'], '张三', true),
        makePaper('paperCont2', ['only-p2.jpg']),
      ],
      createdAt: '2026-11-18T00:00:00Z',
      updatedAt: '2026-11-18T00:00:00Z',
    }
    mocks.responses.push({ name: '张三', number: '' })
    const result = await identifyUnassignedPapers(TASK_ID, [{ name: '张三' }])
    expect(result.duplicates).toEqual(['张三'])
    expect(mocks.appendCalls).toEqual([])
  })
})

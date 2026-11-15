// =============================================================
// identify-papers 续页兜底 — getTask 返回新对象(真实服务语义)时
// 本地镜像必须随并入推进 anchor 末页,否则 3 页以上漏并。
//
// 现有 identify-papers.test 的 mock 返回同一活对象,appendPaperPages
// 直接改到 current.papers 掩盖了缺陷;这里 getTask 返回结构化克隆,
// 还原 grading-service.getTask 每次新对象的真实行为。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingPaper, GradingTask } from '@shared/types'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const filesDir = `${tmpBase}/identify-snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const state: { task: null | GradingTask } = { task: null }
  const responses: Array<{ name: string; number: string }> = []
  const appendCalls: Array<[string, string]> = []
  const completeSimple = vi.fn(async () => {
    const next = responses.shift() ?? { name: '', number: '' }
    return { stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(next) }] }
  })
  const gradingService = {
    // 关键: 每次返回结构化克隆(真实服务语义),不共享活对象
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

vi.mock('electron', () => ({ app: { getPath: () => `${process.env.TEMP || '/tmp'}/identify-snap-user` } }))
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

const TASK_ID = 'snap-t1'

function makePaper(id: string, storedNames: string[]): GradingPaper {
  return {
    id,
    studentName: null,
    files: storedNames.map((n) => ({ name: n, storedName: n, mime: 'image/jpeg', bytes: 2048 })),
    uploadedAt: '2026-09-20T00:00:00Z',
    status: 'unassigned',
  }
}

async function writePageJpeg(storedName: string, label: string): Promise<void> {
  const canvas = createCanvas(160, 226)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, 160, 226)
  ctx.fillStyle = '#000000'
  ctx.font = '14px sans-serif'
  ctx.fillText(label, 8, 24)
  await fsp.writeFile(path.join(mocks.filesDir, storedName), canvas.toBuffer('image/jpeg', 0.9))
}

beforeAll(async () => {
  await fsp.mkdir(mocks.filesDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(mocks.filesDir, { recursive: true, force: true })
})
beforeEach(() => {
  mocks.responses.length = 0
  mocks.appendCalls.length = 0
  mocks.state.task = null
})

describe('续页兜底 — 真实快照语义', () => {
  it('4 页卷(首页姓名+3 续页):全部链式并入,不漏 p3/p4', async () => {
    for (const [n, label] of [['snap-p1.jpg', '张三'], ['snap-p2.jpg', ''], ['snap-p3.jpg', ''], ['snap-p4.jpg', '']] as const) {
      await writePageJpeg(n, label)
    }
    mocks.state.task = {
      id: TASK_ID,
      name: '快照测试',
      semester: 's',
      status: 'draft',
      rubric: [],
      papers: [
        makePaper('paper-1', ['snap-p1.jpg']),
        makePaper('paper-2', ['snap-p2.jpg']),
        makePaper('paper-3', ['snap-p3.jpg']),
        makePaper('paper-4', ['snap-p4.jpg']),
      ],
      createdAt: '2026-09-20T00:00:00Z',
      updatedAt: '2026-09-20T00:00:00Z',
    }
    mocks.responses.push(
      { name: '张三', number: '' },
      { name: '', number: '' },
      { name: '', number: '' },
      { name: '', number: '' },
    )
    const result = await identifyUnassignedPapers(TASK_ID, [{ name: '张三' }])
    expect(result.continuationMerged).toBe(3)
    expect(result.unresolved).toBe(0)
    expect(mocks.appendCalls).toEqual([
      ['paper-1', 'paper-2'],
      ['paper-1', 'paper-3'],
      ['paper-1', 'paper-4'],
    ])
  })
})
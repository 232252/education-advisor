// =============================================================
// batch 68 — 续页兜底双卷选错 anchor 致漏并
// .find 取第一份"同学生+无 AI+末页同 base"卷,不校验 lastPage===prevPage;
// 页号校验在 shouldMergeContinuation 里做,失败即放弃而非继续找下一份。
// 张三名下 paperA=[exam-p1..p3]、paperB=[exam-p4](A 在数组前),
// leftover exam-p5 空身份 → find 命中 A(lastPage=3≠4)拒并,p5 漏并;
// 正确 anchor B(lastPage=4)存在。契约: 选末页页号匹配的卷。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingPaper, GradingTask } from '@shared/types'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const filesDir = `${tmpBase}/identify-dual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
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

vi.mock('electron', () => ({ app: { getPath: () => `${process.env.TEMP || '/tmp'}/identify-dual-user` } }))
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

const TASK_ID = 'dual-t1'

function makePaper(id: string, storedNames: string[], studentName: string | null = null): GradingPaper {
  return {
    id,
    studentName,
    files: storedNames.map((n) => ({ name: n, storedName: n, mime: 'image/jpeg', bytes: 2048 })),
    uploadedAt: '2026-09-20T00:00:00Z',
    status: studentName ? 'pending' : 'unassigned',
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

describe('续页兜底 — 双卷选对 anchor', () => {
  it('末页页号匹配的卷才是 anchor(不取数组首份同 base 卷)', async () => {
    // paperA 已归张三 [p1,p2,p3],paperB 已归张三 [p4];p5 空身份待并
    for (const n of ['dual-p1.jpg', 'dual-p2.jpg', 'dual-p3.jpg', 'dual-p4.jpg', 'dual-p5.jpg']) {
      await writePageJpeg(n, n === 'dual-p1.jpg' ? '张三' : '')
    }
    mocks.state.task = {
      id: TASK_ID,
      name: '双卷测试',
      semester: 's',
      status: 'draft',
      rubric: [],
      papers: [
        makePaper('paperA', ['dual-p1.jpg', 'dual-p2.jpg', 'dual-p3.jpg'], '张三'),
        makePaper('paperB', ['dual-p4.jpg'], '张三'),
        makePaper('paper5', ['dual-p5.jpg']),
      ],
      createdAt: '2026-09-20T00:00:00Z',
      updatedAt: '2026-09-20T00:00:00Z',
    }
    // 只有 paper5 是 target(未归组),识别返回空身份
    mocks.responses.push({ name: '', number: '' })
    const result = await identifyUnassignedPapers(TASK_ID, [{ name: '张三' }])
    // 缺陷形态: find 命中 paperA(lastPage=3≠4)拒并 → p5 漏并
    expect(result.continuationMerged).toBe(1)
    expect(mocks.appendCalls).toEqual([['paperB', 'paper5']])
  })
})
// =============================================================
// batch 77 — 续页兜底 leftovers 须按本轮 targets 过滤(作用域越界)
// 缺陷: 注释声称"目标卷全部来自本轮 targets",代码却取全部未归组卷。
// 上轮遗留/并发新增的带空身份续页(不在 targets)被兜底链式并入本轮
// anchor(可能是另一学生的页),且 unresolved-- 使计数守恒核验误报。
// 构造: getTask 首次返回 targets=[p1],续页阶段返回追加了旧续页 p2
// (带空身份、同源 p1 末页+1)的任务 → 兜底不得并入 p2。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GradingPaper, GradingTask } from '@shared/types'

const mocks = vi.hoisted(() => {
  const tmpBase = process.env.TEMP || process.env.TMP || '/tmp'
  const filesDir = `${tmpBase}/identify-scope-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const state: { task: null | GradingTask; getTaskCalls: number } = { task: null, getTaskCalls: 0 }
  const responses: Array<{ name: string; number: string }> = []
  const appendCalls: Array<[string, string]> = []
  const completeSimple = vi.fn(async () => {
    const next = responses.shift() ?? { name: '', number: '' }
    return { stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(next) }] }
  })
  const gradingService = {
    getTask: async (id: string) => {
      if (!state.task || state.task.id !== id) throw new Error(`批改任务不存在: ${id}`)
      state.getTaskCalls++
      const clone = structuredClone(state.task)
      // 首次 getTask(targets 快照)隐藏旧续页;后续 getTask(续页阶段)暴露它。
      // 旧续页真实存在于 state.task(appendPaperPages 可找到),但不在本轮 targets。
      if (state.getTaskCalls === 1) {
        clone.papers = clone.papers.filter((p) => p.id !== 'paper-stale')
      }
      return clone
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
      if (!anchor || !source) throw new Error(`试卷不存在: ${sourceId}`)
      appendCalls.push([anchorId, sourceId])
      anchor.files.push(...source.files)
      task.papers.splice(task.papers.findIndex((x) => x.id === sourceId), 1)
    },
  }
  return { filesDir, state, responses, appendCalls, completeSimple, gradingService }
})

vi.mock('electron', () => ({ app: { getPath: () => `${process.env.TEMP || '/tmp'}/identify-scope-user` } }))
vi.mock('@earendil-works/pi-ai/compat', () => ({ completeSimple: mocks.completeSimple }))
vi.mock('@napi-rs/canvas', () => ({
  loadImage: async () => { throw new Error('skip crop') },
  createCanvas: () => { throw new Error('skip crop') },
}))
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

const TASK_ID = 'scope-t1'

function makePaper(id: string, storedNames: string[]): GradingPaper {
  return {
    id,
    studentName: null,
    files: storedNames.map((n) => ({ name: n, storedName: n, mime: 'image/jpeg', bytes: 2048 })),
    uploadedAt: '2026-09-20T00:00:00Z',
    status: 'unassigned',
  }
}

beforeAll(async () => {
  await fsp.mkdir(mocks.filesDir, { recursive: true })
  // 首页文件(readIdentity 读取;canvas 已 mock 抛错 → 无图仍调一次模型)
  await fsp.writeFile(path.join(mocks.filesDir, 'exam-p1.jpg'), Buffer.from('fake-jpeg'))
})
afterAll(async () => {
  await fsp.rm(mocks.filesDir, { recursive: true, force: true })
})
beforeEach(() => {
  mocks.responses.length = 0
  mocks.appendCalls.length = 0
  mocks.state.task = null
  mocks.state.getTaskCalls = 0
})

describe('续页兜底 — targets 作用域守卫', () => {
  it('targets 外的旧续页不被并入,计数守恒', async () => {
    // 旧续页 paper-stale 真实存在于任务(上轮遗留,带空身份、同源 exam-p1 末页+1),
    // 但首次 getTask 快照过滤隐藏 → 不在本轮 targets;续页阶段暴露 → 兜底越界并入。
    const stale: GradingPaper = {
      id: 'paper-stale',
      studentName: null,
      files: [{ name: 'exam-p2.jpg', storedName: 'exam-p2.jpg', mime: 'image/jpeg', bytes: 2048 }],
      uploadedAt: '2026-09-20T00:00:00Z',
      status: 'unassigned',
      identity: { name: '', number: '', candidates: [], readAt: '2026-09-19T00:00:00Z' },
    } as GradingPaper
    mocks.state.task = {
      id: TASK_ID,
      name: '作用域测试',
      semester: 's',
      status: 'draft',
      rubric: [],
      papers: [makePaper('paper-1', ['exam-p1.jpg']), stale],
      createdAt: '2026-09-20T00:00:00Z',
      updatedAt: '2026-09-20T00:00:00Z',
    }
    mocks.responses.push({ name: '张三', number: '' })
    const result = await identifyUnassignedPapers(TASK_ID, [{ name: '张三' }])
    // p1 归组张三;旧续页 paper-stale 不在 targets,不得被并入
    expect(result.assigned).toBe(1)
    expect(result.continuationMerged).toBe(0)
    expect(mocks.appendCalls).toEqual([])
    // 计数守恒: assigned(1)+merged(0)+unresolved(0)+duplicates(0)=targets(1)
    expect(result.assigned + result.merged + result.unresolved + result.duplicates.length).toBe(1)
  })
})
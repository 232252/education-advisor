// =============================================================
// batch 73 — 母版标定并发竞态: 文件替换段在任务锁外
// 缺陷: calibrateOverlayTemplate 的 rm/mkdir/writeFile 全程无锁,
// 两次标定交错时 A 写文件 → B rm 删掉 A 的文件 → B 写 → A 后落库
// files=A → task.overlayTemplate 引用已删除样卷(模板预览/复标定丢依据)。
// 契约: 同任务的文件替换+落库必须串行 — 最终磁盘文件集与落库 files 一致。
// 构造: 真实 fs + 受控延迟的 detectQuadForBuffer 编排交错时序。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  dir: '',
  detectImpl: null as ((buf: Buffer) => Promise<{ quad: null; error?: string }>) | null,
  saved: [] as Array<{ files: Array<{ storedName: string }> }>,
  /** 模拟真实任务串行队列(与 grading-service.withTaskLock 同语义) */
  lockTail: Promise<unknown> as Promise<unknown>,
}))
const tmpDir = path.join(
  fileTmpDir(),
  `tpl-cal-conc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
)

vi.mock('electron', () => ({ app: { getPath: () => tmpDir, isPackaged: false } }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ models: {} }) },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({
  resolveModel: () => ({ id: 'vision', input: ['text', 'image'] }),
}))
vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  resolveGradingModelIds: () => ({ providerId: 'p', modelId: 'm' }),
  isVisionModel: () => true,
  apiKeyFor: () => 'key',
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: {
    getTask: async () => ({
      id: 't1',
      rubric: [{ id: 'q-1', title: '一', fullMark: 10, order: 1 }],
    }),
    templateDirPath: () => state.dir,
    runWithTaskLock: vi.fn(async (_taskId: string, fn: () => Promise<unknown>) => {
      const prev = state.lockTail
      const run = prev.then(fn, fn)
      state.lockTail = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    }),
    saveOverlayTemplate: vi.fn(async (_taskId: string, tpl: { files: Array<{ storedName: string }> }) => {
      state.saved.push(tpl)
      return {}
    }),
  },
}))
vi.mock('../../src/main/services/grading/archive-import', () => ({ pdfToPageJpegs: vi.fn() }))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: vi.fn(async () => {
    throw new Error('no llm in test')
  }),
}))
vi.mock('../../src/main/services/grading/media-prep', () => ({ toAiJpeg: vi.fn() }))
vi.mock('../../src/main/services/grading/page-quad-detect', () => ({
  detectQuadForBuffer: vi.fn(async (buf: Buffer) => {
    if (state.detectImpl) return state.detectImpl(buf)
    return { quad: null }
  }),
}))
vi.mock('../../src/main/services/grading/staged-pipeline', () => ({
  buildLocatePrompt: vi.fn(() => ''),
  parseLocateResponse: vi.fn(() => new Map()),
}))

import { calibrateOverlayTemplate } from '../../src/main/services/grading/template-calibrate'

let inputA = ''
let inputB = ''

beforeAll(async () => {
  state.dir = path.join(tmpDir, 'template')
  await fsp.mkdir(tmpDir, { recursive: true })
  inputA = path.join(tmpDir, 'sampleA.jpg')
  inputB = path.join(tmpDir, 'sampleB.jpg')
  await fsp.writeFile(inputA, 'AAA-template-bytes')
  await fsp.writeFile(inputB, 'BBB-template-bytes')
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})
beforeEach(async () => {
  state.saved = []
  state.detectImpl = null
  state.lockTail = Promise.resolve()
  await fsp.rm(state.dir, { recursive: true, force: true }).catch(() => {})
})

describe('calibrateOverlayTemplate — 同任务并发标定串行化', () => {
  it('A 在途时 B 须排队等待,不得交错删档;最终磁盘与落库一致', async () => {
    // A 的四点检测挂起(此时 A 已写完文件、持锁)。发起 B:
    // 缺陷形态(无锁): B 立即执行 rm 删掉 A 的文件 → 交错丢样卷。
    // 修复后(持锁): B 排队等待 A 完成,期间不得落库/不得动 A 的文件。
    let releaseA!: () => void
    const gateA = new Promise<void>((r) => {
      releaseA = r
    })
    let aEntered!: () => void
    const aDetectEntered = new Promise<void>((r) => {
      aEntered = r
    })
    state.detectImpl = async (buf: Buffer) => {
      if (buf.toString().startsWith('AAA')) {
        aEntered()
        await gateA
      }
      return { quad: null }
    }

    const pa = calibrateOverlayTemplate('t1', [inputA])
    await aDetectEntered // A 已过文件替换段,挂在四点检测(持锁)
    const aFiles = await fsp.readdir(state.dir)
    expect(aFiles.length).toBe(1) // A 的样卷已写

    const pb = calibrateOverlayTemplate('t1', [inputB])
    // 给 B 充分的执行机会 — 持锁则 B 不得落库、不得删 A 的文件
    await new Promise((r) => setTimeout(r, 50))
    expect(state.saved.length).toBe(0) // B 被锁排队,未落库
    expect(await fsp.readdir(state.dir)).toEqual(aFiles) // A 的文件未被 B 删

    releaseA()
    await pa // A 完成落库
    await pb // B 随后执行(rm A 写 B,顺序安全)

    expect(state.saved.length).toBe(2)
    const lastSaved = state.saved[state.saved.length - 1]!
    const onDisk = new Set(await fsp.readdir(state.dir))
    // 核心契约: 最终落库引用的每个样卷文件都必须在磁盘上
    for (const f of lastSaved.files) {
      expect(onDisk.has(f.storedName)).toBe(true)
    }
    // 磁盘文件集与落库 files 完全一致(无悬空残留)
    expect(onDisk.size).toBe(lastSaved.files.length)
  })

  it('单次标定照常落库(回归锚)', async () => {
    const r = await calibrateOverlayTemplate('t1', [inputA])
    expect(r.pages).toBe(1)
    expect(state.saved.length).toBe(1)
    const onDisk = await fsp.readdir(state.dir)
    expect(onDisk).toEqual(state.saved[0]!.files.map((f) => f.storedName))
  })
})
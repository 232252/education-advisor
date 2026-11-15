// =============================================================
// batch 28 — 超页试卷落库失败不得中断整任务
// detectQuadsForTask 原对 saveOverlayQuads 未捕获:落库拒 >20 页
// (grading-service 校验)时整任务中途抛错,后续卷全跳过、已花 AI
// 调用白费。契约: 单份落库失败记错继续,其余卷照常检测落库。
// mock 内部依赖(quad-cv/media-prep/llm-call),不 mock 被测模块自身。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getTask: vi.fn(),
  paperFilePath: vi.fn(),
  saveOverlayQuads: vi.fn(),
  readFile: vi.fn(),
  loadImage: vi.fn(),
  createCanvas: vi.fn(),
  detectQuadInGray: vi.fn(),
}))

vi.mock('node:fs/promises', () => ({ default: { readFile: mocks.readFile } }))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), default: { log: vi.fn() } }))
vi.mock('@napi-rs/canvas', () => ({
  loadImage: mocks.loadImage,
  createCanvas: mocks.createCanvas,
}))
vi.mock('../../src/main/services/grading/quad-cv', () => ({
  buildQuadPrompt: vi.fn(() => 'PROMPT'),
  detectQuadInGray: mocks.detectQuadInGray,
  parseQuadResponse: vi.fn(),
  rgbaToGray: vi.fn(() => ({ gray: new Uint8Array(4), width: 2, height: 2 })),
}))
vi.mock('../../src/main/services/grading/media-prep', () => ({
  toAiJpegBuffer: vi.fn(async () => Buffer.from('jpeg')),
}))
vi.mock('../../src/main/services/grading/llm-call', () => ({
  completeGradingCall: vi.fn(),
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({}) },
}))
vi.mock('../../src/main/services/pi-ai/model-utils', () => ({ resolveModel: vi.fn() }))
vi.mock('../../src/main/services/grading/grading-pipeline', () => ({
  apiKeyFor: vi.fn(),
  isVisionModel: vi.fn(),
  resolveGradingModelIds: vi.fn(() => ({ providerId: 'p', modelId: 'm' })),
}))
vi.mock('../../src/main/services/grading/grading-service', () => ({
  gradingService: {
    getTask: mocks.getTask,
    paperFilePath: mocks.paperFilePath,
    saveOverlayQuads: mocks.saveOverlayQuads,
  },
}))

import { detectQuadsForTask } from '../../src/main/services/grading/page-quad-detect'

const QUAD = {
  tl: { x: 10, y: 10 },
  tr: { x: 390, y: 10 },
  br: { x: 390, y: 550 },
  bl: { x: 10, y: 550 },
  source: 'cv',
  confidence: 0.9,
  imageWidth: 400,
  imageHeight: 560,
}

function paper(id: string, pages: number) {
  return {
    id,
    studentName: id,
    files: Array.from({ length: pages }, (_, i) => ({
      name: `${id}-p${i + 1}.jpg`,
      storedName: `${id}-p${i + 1}.jpg`,
      mime: 'image/jpeg',
      bytes: 16,
    })),
    status: 'pending',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readFile.mockResolvedValue(Buffer.from('img'))
  mocks.paperFilePath.mockImplementation((_t: string, s: string) => `/tmp/${s}`)
  mocks.loadImage.mockResolvedValue({ width: 400, height: 560 })
  mocks.createCanvas.mockReturnValue({
    getContext: () => ({
      drawImage: () => undefined,
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    }),
  })
  // CV 高置信 → 不升 AI,聚焦落库容错
  mocks.detectQuadInGray.mockReturnValue(QUAD)
})

describe('detectQuadsForTask — 单份落库失败不中断', () => {
  it('21 页卷落库被拒 → 记错继续,2 页卷照常落库', async () => {
    mocks.getTask.mockResolvedValue({
      id: 't1',
      papers: [paper('big', 21), paper('small', 2)],
    })
    mocks.saveOverlayQuads.mockImplementation(async (_t: string, paperId: string) => {
      if (paperId === 'big') throw new Error('单份试卷页数异常(>20)')
      return {}
    })

    const results = await detectQuadsForTask('t1', { useAiFallback: false })

    expect(results.map((r) => r.paperId)).toEqual(['big', 'small'])
    expect(mocks.saveOverlayQuads).toHaveBeenCalledWith('t1', 'small', expect.any(Array))
    expect(mocks.saveOverlayQuads).toHaveBeenCalledWith('t1', 'big', expect.any(Array))
  })
})
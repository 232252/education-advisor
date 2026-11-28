// =============================================================
// template-calibrate — 校验失败不得先删旧模板
//
// 缺陷: 扩展名/文件校验在 rm 旧模板目录之后,传 .gif 抛错但旧标定
// 文件已删、库仍引用 → 套打坐标丢失。契约: 全部输入校验通过后才删旧档。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dir: '' }))
const tmpDir = path.join(fileTmpDir(), `tpl-cal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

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
    getTask: async () => ({ id: 't1', rubric: [{ id: 'q-1', title: '一', fullMark: 10, order: 1 }] }),
    templateDirPath: () => state.dir,
  },
}))
vi.mock('../../src/main/services/grading/archive-import', () => ({ pdfToPageJpegs: vi.fn() }))
vi.mock('../../src/main/services/grading/llm-call', () => ({ completeGradingCall: vi.fn() }))
vi.mock('../../src/main/services/grading/media-prep', () => ({ toAiJpeg: vi.fn() }))
vi.mock('../../src/main/services/grading/page-quad-detect', () => ({ detectQuadForBuffer: vi.fn() }))
vi.mock('../../src/main/services/grading/staged-pipeline', () => ({
  buildLocatePrompt: vi.fn(),
  parseLocateResponse: vi.fn(),
}))

import { calibrateOverlayTemplate } from '../../src/main/services/grading/template-calibrate'

beforeAll(async () => {
  state.dir = path.join(tmpDir, 'template')
  await fsp.mkdir(state.dir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
})

describe('calibrateOverlayTemplate — 校验先于删档', () => {
  it('非法扩展名抛错,旧模板文件保留', async () => {
    // 预置旧标定文件
    const oldFile = path.join(state.dir, 'old-page.jpg')
    await fsp.writeFile(oldFile, 'old-template-bytes')
    const badInput = path.join(tmpDir, 'sample.gif')
    await fsp.writeFile(badInput, 'gif-bytes')

    await expect(calibrateOverlayTemplate('t1', [badInput])).rejects.toThrow()
    // 修复点: 校验失败不得删除旧模板
    await expect(fsp.access(oldFile)).resolves.toBeUndefined()
    expect((await fsp.readFile(oldFile)).toString()).toBe('old-template-bytes')
  })

  it('不存在的文件抛错,旧模板保留', async () => {
    const oldFile = path.join(state.dir, 'old-page.jpg')
    await fsp.writeFile(oldFile, 'keep-me')
    await expect(
      calibrateOverlayTemplate('t1', [path.join(tmpDir, 'no-such-file.jpg')]),
    ).rejects.toThrow()
    await expect(fsp.access(oldFile)).resolves.toBeUndefined()
  })
})
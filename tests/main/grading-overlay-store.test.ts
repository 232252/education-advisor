// =============================================================
// batch 161 — grading/overlay-store(从 grading-service 抽出的套打落库)
//
// 抽出目的:四点归一/校准钳制/母版逐题框校验原本埋在 1000+ 行 service 里,
// 验证这些「打印件正确性关键路径」必须起整套文件存储。现在依赖注入
// (getTask/saveTask/withTaskLock),可在内存里直接测。
//
// 本测试锁行为(batch73/103/106/116/142 的既有契约):
//   - 四点:源白名单、几何可用性(人工点豁免)、页数必须与扫描件一致;
//   - 校准:字符串数字归一为 number、90–110 / ±30mm 值域、合并保留旧字段;
//   - 母版:文件项字段齐全 + 存储名无穿越、逐题框按量规过滤并钳制 0-1、
//     calibratedAt 仅在非空字符串时落库、skipLock 时不重复加锁。
// =============================================================

import { describe, expect, it, vi } from 'vitest'
import {
  createOverlayStore,
  sanitizeQuad,
} from '../../src/main/services/grading/overlay-store'
import type { GradingTask, PageQuad } from '../../src/shared/types'

function quadFixture(overrides: Partial<PageQuad> = {}): PageQuad {
  return {
    tl: { x: 0, y: 0 },
    tr: { x: 100, y: 0 },
    br: { x: 100, y: 100 },
    bl: { x: 0, y: 100 },
    source: 'ai',
    confidence: 0.8,
    imageWidth: 100,
    imageHeight: 100,
    ...overrides,
  } as PageQuad
}

function makeDeps(task: GradingTask) {
  const saveTask = vi.fn(async (_id: string, _task: GradingTask) => {})
  const withTaskLock = vi.fn(async <T>(_id: string, fn: () => Promise<T>) => fn())
  const getTask = vi.fn(async (_id: string) => structuredClone(task))
  const store = createOverlayStore({ getTask, saveTask, withTaskLock })
  return { store, getTask, saveTask, withTaskLock }
}

function taskFixture(overrides: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '月考',
    semester: '2026-秋',
    status: 'ready',
    rubric: [{ id: 'q-1', title: '第一题', fullMark: 10, order: 1 }],
    papers: [
      {
        id: 'paper-1',
        files: [{ storedName: 'p1.jpg' }, { storedName: 'p2.jpg' }],
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  } as unknown as GradingTask
}

describe('sanitizeQuad — 四点归一', () => {
  it('合法自动四点原样保留(confidence 钳制,detectedAt 透传)', () => {
    const q = sanitizeQuad({ ...quadFixture(), confidence: 2, detectedAt: '2026-11-01' })
    expect(q).toMatchObject({ source: 'ai', confidence: 1, detectedAt: '2026-11-01' })
  })

  it('null / 非对象 / 非法 source / 缺坐标 → null', () => {
    expect(sanitizeQuad(null)).toBeNull()
    expect(sanitizeQuad('x')).toBeNull()
    expect(sanitizeQuad({ ...quadFixture(), source: 'magic' })).toBeNull()
    expect(sanitizeQuad({ ...quadFixture(), bl: null })).toBeNull()
  })

  it('几何不可用的自动点丢弃,人工点是最终真相(豁免几何检查)', () => {
    // 退化四点(全部重合)对自动来源不可用
    const degenerate = {
      tl: { x: 5, y: 5 },
      tr: { x: 5, y: 5 },
      br: { x: 5, y: 5 },
      bl: { x: 5, y: 5 },
      source: 'ai',
      imageWidth: 100,
      imageHeight: 100,
    }
    expect(sanitizeQuad(degenerate)).toBeNull()
    expect(sanitizeQuad({ ...degenerate, source: 'manual' })).toMatchObject({ source: 'manual' })
  })
})

describe('saveQuads', () => {
  it('正常落库:写入 overlayQuads 且在锁内保存', async () => {
    const { store, saveTask, withTaskLock } = makeDeps(taskFixture())
    const quads = [quadFixture(), null]
    const task = await store.saveQuads('grading-1', 'paper-1', quads)
    expect(task.papers[0]?.overlayQuads).toHaveLength(2)
    expect(saveTask).toHaveBeenCalledTimes(1)
    expect(withTaskLock).toHaveBeenCalledWith('grading-1', expect.any(Function))
  })

  it('空数组 / 超过 20 页拒绝', async () => {
    const { store } = makeDeps(taskFixture())
    await expect(store.saveQuads('grading-1', 'paper-1', [])).rejects.toThrow('quads 必须是非空数组')
    await expect(
      store.saveQuads(
        'grading-1',
        'paper-1',
        Array.from({ length: 21 }, () => null),
      ),
    ).rejects.toThrow('页数异常')
  })

  it('页数与扫描件不一致拒绝(batch106: 缺页不许伪装已对齐)', async () => {
    const { store } = makeDeps(taskFixture())
    await expect(store.saveQuads('grading-1', 'paper-1', [quadFixture()])).rejects.toThrow(
      '不一致',
    )
  })

  it('无扫描件 / 试卷不存在拒绝', async () => {
    const noFiles = taskFixture({
      papers: [{ id: 'paper-1', files: [] }],
    } as never)
    const { store } = makeDeps(noFiles)
    await expect(store.saveQuads('grading-1', 'paper-1', [null])).rejects.toThrow('没有扫描件')

    const { store: store2 } = makeDeps(taskFixture())
    await expect(store2.saveQuads('grading-1', 'paper-x', [quadFixture(), null])).rejects.toThrow(
      '试卷不存在',
    )
  })
})

describe('savePrintSettings', () => {
  it('校准字符串数字归一为 number 落库(batch103),并与旧字段合并', async () => {
    const base = taskFixture({ overlayPrint: { paperSpecId: 'a4', deviceName: 'old' } } as never)
    const { store } = makeDeps(base)
    const task = await store.savePrintSettings('grading-1', {
      calibration: { scalePct: '101.5', dxMm: '-2', dyMm: '0.5' },
    } as never)
    expect(task.overlayPrint).toMatchObject({
      paperSpecId: 'a4',
      deviceName: 'old',
      calibration: { scalePct: 101.5, dxMm: -2, dyMm: 0.5 },
    })
  })

  it('值域/类型非法一律拒绝且不落盘', async () => {
    const { store, saveTask } = makeDeps(taskFixture())
    const bads = [
      { paperSpecId: 'nope' },
      { deviceName: 'x'.repeat(201) },
      { calibration: 'nope' },
      { calibration: { scalePct: 50, dxMm: 0, dyMm: 0 } },
      { calibration: { scalePct: 100, dxMm: 31, dyMm: 0 } },
      { calibration: { scalePct: '', dxMm: 0, dyMm: 0 } },
    ]
    for (const bad of bads) {
      await expect(store.savePrintSettings('grading-1', bad as never)).rejects.toThrow()
    }
    expect(saveTask).not.toHaveBeenCalled()
  })
})

describe('saveTemplate', () => {
  const files = [
    { name: '母版1.jpg', storedName: 'm1.jpg', mime: 'image/jpeg', bytes: 1024 },
  ]

  it('文件项/存储名校验:缺字段或路径穿越拒绝', async () => {
    const { store } = makeDeps(taskFixture())
    await expect(store.saveTemplate('grading-1', { files: [] })).rejects.toThrow('非空数组')
    await expect(
      store.saveTemplate('grading-1', { files: [{ name: 'x' }] as never }),
    ).rejects.toThrow('需含 name/storedName/mime/bytes')
    await expect(
      store.saveTemplate('grading-1', {
        files: [{ ...files[0], storedName: '../evil.jpg' }] as never,
      }),
    ).rejects.toThrow('非法样卷存储名')
    await expect(
      store.saveTemplate('grading-1', { files: Array.from({ length: 21 }, () => files[0]) }),
    ).rejects.toThrow('样卷页数异常')
  })

  it('逐题作答区按量规过滤并钳制 0-1;calibratedAt 仅非空字符串落库', async () => {
    const { store } = makeDeps(taskFixture())
    const task = await store.saveTemplate('grading-1', {
      files,
      boxes: {
        'q-1': { page: 2, x: -1, y: 2, w: 0, h: 9 } as never,
        'q-unknown': { page: 0, x: 0, y: 0, w: 0.1, h: 0.1 } as never,
      },
      calibratedAt: '2026-11-01T00:00:00Z',
    })
    expect(task.overlayTemplate?.boxes).toEqual({ 'q-1': { page: 2, x: 0, y: 1, w: 0.02, h: 1 } })
    expect(task.overlayTemplate?.calibratedAt).toBe('2026-11-01T00:00:00Z')

    const { store: s2 } = makeDeps(taskFixture())
    const t2 = await s2.saveTemplate('grading-1', { files, calibratedAt: '   ' })
    expect(t2.overlayTemplate?.calibratedAt).toBeUndefined()
  })

  it('四点走同一归一;skipLock 时不加锁(调用方已持锁)', async () => {
    const { store, withTaskLock } = makeDeps(taskFixture())
    const task = await store.saveTemplate(
      'grading-1',
      { files, quads: [quadFixture()] },
      { skipLock: true },
    )
    expect(task.overlayTemplate?.quads).toHaveLength(1)
    expect(withTaskLock).not.toHaveBeenCalled()

    const { store: s2, withTaskLock: lock2 } = makeDeps(taskFixture())
    await s2.saveTemplate('grading-1', { files })
    expect(lock2).toHaveBeenCalledTimes(1)
  })
})

// =============================================================
// batch 173 — grading/paper-intake(试卷导入边界,从 service 抽出)
//
// 导入是最后一个"文件摄入"巨石(展开/校验/拷贝/登记/落库),历史修过
// batch51(同批同名静默覆盖串卷)、batch106(跨次批次序号)、batch169(失败回收)。
// 抽出后可用临时目录直接测边界,不必起整个 service:
//   - 空批次 / 空文件列表 / 空路径 / 不支持类型 / 非文件 / 超 25MB;
//   - 单任务 300 份上限(超限时不落盘任何文件);
//   - batch51 同名净化碰撞:两条记录必须指向不同物理文件;
//   - 状态闸:非 draft/ready/review 拒绝导入。
// =============================================================

import { fileTmpDir } from './helpers/temp-dir'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

const { createPaperIntake } = await import('../../src/main/services/grading/paper-intake')
import type { GradingTask } from '../../src/shared/types'

const root = path.join(fileTmpDir(), `paper-intake-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
const filesDir = path.join(root, 'files')
const srcDir = path.join(root, 'src')

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.alloc(64, 0x41),
  Buffer.from([0xff, 0xd9]),
])

function taskFixture(overrides: Partial<GradingTask> = {}): GradingTask {
  return {
    id: 'grading-1',
    name: '月考',
    semester: '2026-秋',
    status: 'draft',
    rubric: [],
    papers: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  } as unknown as GradingTask
}

function makeIntake(task: GradingTask) {
  const saveTask = vi.fn(async (_id: string, _t: GradingTask) => {})
  const withTaskLock = vi.fn(async <T>(_id: string, fn: () => Promise<T>) => fn())
  const getTask = vi.fn(async () => structuredClone(task))
  const intake = createPaperIntake({
    getTask,
    saveTask,
    withTaskLock,
    taskFilesDir: (id) => path.join(filesDir, id),
  })
  return { intake, saveTask, getTask, withTaskLock }
}

async function makeSrc(name: string, data: Buffer = JPEG): Promise<string> {
  const p = path.join(srcDir, name)
  await fsp.writeFile(p, data)
  return p
}

async function filesUnder(dir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(dir)).sort()
  } catch {
    return []
  }
}

beforeAll(async () => {
  await fsp.mkdir(srcDir, { recursive: true })
})
afterAll(async () => {
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

describe('paper-intake — 校验边界', () => {
  it('空批次 / 批次内空文件列表 / 空路径拒绝', async () => {
    const { intake } = makeIntake(taskFixture())
    await expect(intake.importPapers('grading-1', [])).rejects.toThrow('导入批次不能为空')
    // 空文件列表在展开阶段就被拦(archive-import 的口径),错误文案以此为准;
    // importPapers 里的"每批必须包含至少一个文件"是展开后的防御分支。
    await expect(intake.importPapers('grading-1', [{ files: [] }])).rejects.toThrow(
      '没有可导入的试卷图片',
    )
    await expect(intake.importPapers('grading-1', [{ files: [{ path: '' }] }])).rejects.toThrow(
      '不支持的文件类型',
    )
    expect(await filesUnder(path.join(filesDir, 'grading-1'))).toEqual([])
  })

  it('不支持的类型 / 非文件路径 / 超 25MB 拒绝,且不残留文件', async () => {
    const { intake } = makeIntake(taskFixture())
    const bad = await makeSrc('note.txt', Buffer.from('x'))
    await expect(intake.importPapers('grading-1', [{ files: [{ path: bad }] }])).rejects.toThrow(
      '不支持的文件类型',
    )

    const dirAsFile = path.join(srcDir, 'fake.jpg')
    await fsp.mkdir(dirAsFile, { recursive: true })
    await expect(
      intake.importPapers('grading-1', [{ files: [{ path: dirAsFile }] }]),
    ).rejects.toThrow('不是文件')

    const big = await makeSrc('big.jpg')
    await fsp.truncate(big, 26 * 1024 * 1024)
    await expect(intake.importPapers('grading-1', [{ files: [{ path: big }] }])).rejects.toThrow(
      '上限',
    )
    expect(await filesUnder(path.join(filesDir, 'grading-1'))).toEqual([])
  })

  it('单任务 300 份上限:超限拒绝且不拷贝', async () => {
    const papers = Array.from({ length: 300 }, (_, i) => ({
      id: `paper-${i}`,
      studentName: null,
      files: [],
      uploadedAt: '2026-11-01T00:00:00.000Z',
      status: 'unassigned',
    }))
    const { intake } = makeIntake(taskFixture({ papers } as never))
    const img = await makeSrc('one.jpg')
    await expect(
      intake.importPapers('grading-1', [{ files: [{ path: img }] }]),
    ).rejects.toThrow('超出单任务试卷上限')
    expect(await filesUnder(path.join(filesDir, 'grading-1'))).toEqual([])
  })

  it('状态闸:非 draft/ready/review 拒绝', async () => {
    const { intake } = makeIntake(taskFixture({ status: 'published' }))
    const img = await makeSrc('x.jpg')
    await expect(
      intake.importPapers('grading-1', [{ files: [{ path: img }] }]),
    ).rejects.toThrow('不可导入试卷')
  })
})

describe('paper-intake — 落盘语义', () => {
  it('batch51 同名碰撞:两份文件指向不同物理文件', async () => {
    const { intake, saveTask } = makeIntake(taskFixture())
    const a = await makeSrc('scan.jpg')
    const b = await makeSrc('scan-copy.jpg')
    const task = await intake.importPapers('grading-1', [
      {
        files: [
          { path: a, name: '扫描 件.jpg' },
          { path: b, name: '扫描件.jpg' },
        ],
      },
    ])
    const files = task.papers[0]?.files ?? []
    expect(files).toHaveLength(2)
    expect(new Set(files.map((f) => f.storedName)).size).toBe(2)
    const onDisk = await filesUnder(path.join(filesDir, 'grading-1'))
    expect(onDisk).toHaveLength(2)
    expect(saveTask).toHaveBeenCalledTimes(1)
  })

  it('成功导入:每批一份试卷、mime 与字节数登记正确', async () => {
    const { intake } = makeIntake(taskFixture())
    const p1 = await makeSrc('c1.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]))
    const p2 = await makeSrc('c2.jpg')
    const task = await intake.importPapers('grading-1', [
      { files: [{ path: p1 }] },
      { files: [{ path: p2 }] },
    ])
    expect(task.papers).toHaveLength(2)
    expect(task.papers[0]?.files[0]).toMatchObject({ mime: 'image/png', bytes: 6 })
    expect(task.papers[1]?.files[0]?.mime).toBe('image/jpeg')
  })
})

// =============================================================
// batch 274 — 学业成绩 IPC(ipc/academic/grade-handlers.ts)的边界测试(此前 30 个分支没盖)
//
// 这 4 个入口经本机 WebUI 网关同样可达。顺带照出两处:
//   ① batchSetGrades 写盘中途抛错时,跳过了「作废这些学生的成绩缓存」—— 成绩是多文件写,
//      前面几个学生可能已经落盘,界面却继续读 5 秒 TTL 内的旧分;
//   ② 班级成绩的 subjectId 不校验类型,数字会原样传进服务层。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '@shared/ipc-channels'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

const mocks = vi.hoisted(() => ({
  getGrades: vi.fn(async () => []),
  batchSetGrades: vi.fn(async () => 0),
  removeGrades: vi.fn(async () => 0),
  getClassGrades: vi.fn(async () => ({})),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: class {},
}))
vi.mock('../../src/main/services/academic-service', () => ({
  academicService: {
    getGrades: mocks.getGrades,
    batchSetGrades: mocks.batchSetGrades,
    removeGrades: mocks.removeGrades,
    getClassGrades: mocks.getClassGrades,
  },
}))

import { registerAcademicGradeHandlers } from '../../src/main/ipc/academic/grade-handlers'
import { academicCache } from '../../src/main/ipc/academic/cache'

async function call(channel: string, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn({} as never, ...args)
}

const record = (over: Record<string, unknown> = {}) => ({
  examId: 'exam-1',
  subjectId: 'math',
  studentName: '张三',
  score: 90,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  academicCache.grades.clear()
  academicCache.classGrades.clear()
  registerAcademicGradeHandlers()
})

describe('读取学生成绩', () => {
  it('名字先清洗;首次读服务并缓存;缓存命中时也只给这个学生的记录(防撞名串显)', async () => {
    mocks.getGrades.mockResolvedValueOnce([
      record(),
      record({ studentName: '张三丰', score: 1 }),
    ])
    const first = (await call(IPC.IPC_ACADEMIC_GET_GRADES, '  张三  ')) as { data: unknown[] }
    expect(mocks.getGrades).toHaveBeenCalledWith('张三')
    expect(first.data).toEqual([record()])

    const second = (await call(IPC.IPC_ACADEMIC_GET_GRADES, '张三')) as { data: unknown[] }
    expect(mocks.getGrades).toHaveBeenCalledTimes(1)
    expect(second.data).toEqual([record()])
  })

  it('名字不合法 → 失败信封,不读服务', async () => {
    const r = (await call(IPC.IPC_ACADEMIC_GET_GRADES, '../x')) as { success: boolean }
    expect(r.success).toBe(false)
    expect(mocks.getGrades).not.toHaveBeenCalled()
  })
})

describe('批量设置成绩', () => {
  it('非数组 → 失败;空数组 → 成功 0 且不写', async () => {
    expect(((await call(IPC.IPC_ACADEMIC_BATCH_SET_GRADES, 'x')) as { success: boolean }).success).toBe(
      false,
    )
    expect(await call(IPC.IPC_ACADEMIC_BATCH_SET_GRADES, [])).toEqual({ success: true, data: 0 })
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
  })

  it('记录不是对象、缺 examId / subjectId / studentName → 失败且一个都不写', async () => {
    for (const bad of [null, record({ examId: '' }), record({ subjectId: 1 }), record({ studentName: '' })]) {
      const r = (await call(IPC.IPC_ACADEMIC_BATCH_SET_GRADES, [record(), bad])) as {
        success: boolean
      }
      expect(r.success, JSON.stringify(bad)).toBe(false)
    }
    expect(mocks.batchSetGrades).not.toHaveBeenCalled()
  })

  it('合法 → 名字先清洗再写;写完后这些学生的成绩缓存与班级成绩缓存作废', async () => {
    academicCache.grades.set('张三', [record()] as never)
    academicCache.classGrades.set('k', {} as never)
    mocks.batchSetGrades.mockResolvedValueOnce(2)
    const r = await call(IPC.IPC_ACADEMIC_BATCH_SET_GRADES, [
      record({ studentName: ' 张三 ' }),
      record({ studentName: '李四' }),
    ])
    expect(r).toEqual({ success: true, data: 2 })
    const sent = mocks.batchSetGrades.mock.calls[0][0] as Array<{ studentName: string }>
    expect(sent.map((x) => x.studentName)).toEqual(['张三', '李四'])
    expect(academicCache.grades.get('张三')).toBeFalsy()
    expect(academicCache.classGrades.get('k')).toBeFalsy()
  })

  it('写盘中途抛错 → 失败信封,但这些学生的成绩缓存照样作废(可能已经落了一部分)', async () => {
    academicCache.grades.set('张三', [record()] as never)
    academicCache.classGrades.set('k', {} as never)
    expect(academicCache.grades.get('张三')).toBeTruthy()
    mocks.batchSetGrades.mockRejectedValueOnce(new Error('EBUSY'))
    const r = (await call(IPC.IPC_ACADEMIC_BATCH_SET_GRADES, [record()])) as { success: boolean }
    expect(r.success).toBe(false)
    expect(academicCache.grades.get('张三')).toBeFalsy()
    expect(academicCache.classGrades.get('k')).toBeFalsy()
  })
})

describe('删除一个学生在某场考试的成绩', () => {
  it('参数不是非空字符串 → 失败;成功后作废该学生缓存', async () => {
    expect(((await call(IPC.IPC_ACADEMIC_REMOVE_GRADES, '', 'exam-1')) as { success: boolean }).success).toBe(
      false,
    )
    expect(
      ((await call(IPC.IPC_ACADEMIC_REMOVE_GRADES, '张三', 7)) as { success: boolean }).success,
    ).toBe(false)
    expect(mocks.removeGrades).not.toHaveBeenCalled()

    academicCache.grades.set('张三', [record()] as never)
    mocks.removeGrades.mockResolvedValueOnce(3)
    expect(await call(IPC.IPC_ACADEMIC_REMOVE_GRADES, ' 张三 ', 'exam-1')).toEqual({
      success: true,
      data: 3,
    })
    expect(mocks.removeGrades).toHaveBeenCalledWith('张三', 'exam-1')
    expect(academicCache.grades.get('张三')).toBeFalsy()
  })
})

describe('读取班级成绩', () => {
  it('studentNames 非数组 / examId 非字符串 / subjectId 非字符串 → 失败,不读服务', async () => {
    for (const args of [
      ['张三', 'exam-1'],
      [['张三'], 7],
      [['张三'], 'exam-1', 9],
    ]) {
      const r = (await call(IPC.IPC_ACADEMIC_GET_CLASS_GRADES, ...args)) as { success: boolean }
      expect(r.success, JSON.stringify(args)).toBe(false)
    }
    expect(mocks.getClassGrades).not.toHaveBeenCalled()
  })

  it('合法 → 名字清洗后交给服务;名单顺序不同算同一份,走缓存;科目缺省与指定科目不互串', async () => {
    mocks.getClassGrades.mockResolvedValueOnce({ 张三: [record()] })
    const a = await call(IPC.IPC_ACADEMIC_GET_CLASS_GRADES, [' 李四', '张三' ], 'exam-1')
    expect(mocks.getClassGrades).toHaveBeenCalledWith(['李四', '张三'], 'exam-1', undefined)
    expect(a).toEqual({ success: true, data: { 张三: [record()] } })

    const b = await call(IPC.IPC_ACADEMIC_GET_CLASS_GRADES, ['张三', '李四'], 'exam-1')
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(1)
    expect(b).toEqual({ success: true, data: { 张三: [record()] } })

    mocks.getClassGrades.mockResolvedValueOnce({ 张三: [record({ score: 1 })] })
    await call(IPC.IPC_ACADEMIC_GET_CLASS_GRADES, ['张三', '李四'], 'exam-1', 'math')
    expect(mocks.getClassGrades).toHaveBeenCalledTimes(2)
    expect(mocks.getClassGrades).toHaveBeenLastCalledWith(['张三', '李四'], 'exam-1', 'math')
  })
})

// =============================================================
// 实验申请工具(lab_list_applications / lab_decide_application)— ADR 0016
// 覆盖: 列表只读且不带回联系方式;审批先教师确认再写入,取消时状态不变;
//       已处理过的申请不能再审批;实验室关着时两个工具都拒绝
// =============================================================

import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  decide: vi.fn(),
  confirm: vi.fn(),
  labEnabled: true,
}))

vi.mock('electron', () => ({
  app: { getPath: () => path.join(fileTmpDir(), 'lab-app-tools-test'), isPackaged: false },
}))
vi.mock('../../src/main/services/lab/lab-switch', () => ({
  requireLabEnabled: () => {
    if (!mocks.labEnabled) throw new Error('实验室已在设置里关闭')
  },
}))
vi.mock('../../src/main/services/lab/applications-service', () => ({
  labApplicationsService: { list: mocks.list, decide: mocks.decide },
}))
vi.mock('../../src/main/services/teacher-confirm', () => ({
  requireTeacherConfirm: mocks.confirm,
}))

import {
  labDecideApplicationTool,
  labListApplicationsTool,
} from '../../src/main/services/eaa/tools/lab-application-tools'

interface ToolResult {
  content: Array<{ text: string }>
  details: Record<string, unknown>
}

/** 工具的 execute 参数类型由 schema 推出来; 测试里统一按 (id, params) 调用 */
const exec = (tool: unknown, params: unknown = {}) =>
  (tool as { execute: (...args: unknown[]) => Promise<ToolResult> }).execute('call-1', params)
// biome-ignore lint/suspicious/noExplicitAny: 测试里按鸭子类型读工具返回的 JSON
const data = (result: ToolResult): Record<string, any> =>
  JSON.parse(result.content[0]?.text ?? '{}') as Record<string, any>

const application = (id: string, status: 'pending' | 'approved' | 'rejected' = 'pending') => ({
  id,
  applicantName: `申请人${id}`,
  contact: '13800000000',
  useTime: '周一第 3 节',
  className: '七年级1班',
  experimentIds: ['e1'],
  experimentNames: ['二氧化碳制取'],
  extraExperiments: [],
  notes: '需要 20 个烧杯',
  status,
  createdAt: '2026-12-01T00:00:00.000Z',
  decidedAt: status === 'pending' ? null : '2026-12-02T00:00:00.000Z',
  decideNote: status === 'pending' ? '' : '同意',
})

const ROWS = [application('a1'), application('a2', 'approved'), application('a3', 'rejected')]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.labEnabled = true
  mocks.list.mockResolvedValue(structuredClone(ROWS))
  mocks.decide.mockImplementation(async (id, decision, note) => ({ ...application(id), status: decision, decideNote: note ?? '' }))
  mocks.confirm.mockResolvedValue(undefined)
})

describe('lab_list_applications', () => {
  it('只读:不确认、不写入', async () => {
    await exec(labListApplicationsTool)
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.decide).not.toHaveBeenCalled()
  })

  it('返回申请单但去掉联系方式;给出待审批数量', async () => {
    const result = data(await exec(labListApplicationsTool))
    expect(result.total).toBe(3)
    expect(result.pending).toBe(1)
    expect(result.applications.map((row: { id: string }) => row.id)).toEqual(['a1', 'a2', 'a3'])
    expect(JSON.stringify(result)).not.toContain('13800000000')
    expect(Object.keys(result.applications[0])).not.toContain('contact')
    expect(result.applications[0]).toMatchObject({
      applicantName: '申请人a1',
      className: '七年级1班',
      useTime: '周一第 3 节',
      experimentNames: ['二氧化碳制取'],
      notes: '需要 20 个烧杯',
      status: 'pending',
    })
  })

  it('按状态过滤;条数有上限', async () => {
    mocks.list.mockResolvedValue(Array.from({ length: 600 }, (_, i) => application(`a${i}`)))
    const pending = data(await exec(labListApplicationsTool, { status: 'pending' }))
    expect(pending.total).toBe(600)
    expect(pending.showing).toBe(50)
    expect(pending.applications).toHaveLength(50)
  })

  it('实验室关着时拒绝', async () => {
    mocks.labEnabled = false
    await expect(exec(labListApplicationsTool)).rejects.toThrow('实验室已在设置里关闭')
    expect(mocks.list).not.toHaveBeenCalled()
  })
})

describe('lab_decide_application', () => {
  it('先教师确认(写明申请人、班级、时间、实验),确认之后才写入', async () => {
    const result = await exec(labDecideApplicationTool, { id: 'a1', decision: 'approved', note: '同意' })
    expect(mocks.confirm).toHaveBeenCalledWith(
      {
        kind: 'lab-write',
        detail: '通过实验申请:申请人a1 · 七年级1班 · 周一第 3 节 · 二氧化碳制取',
      },
      undefined,
    )
    expect(mocks.decide).toHaveBeenCalledWith('a1', 'approved', '同意')
    expect(mocks.confirm.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.decide.mock.invocationCallOrder[0] as number,
    )
    expect(JSON.stringify(result)).not.toContain('13800000000')
  })

  it('教师取消:申请状态不变', async () => {
    mocks.confirm.mockRejectedValue(new Error('教师取消了实验室写入，实验室台账未更改'))
    await expect(
      exec(labDecideApplicationTool, { id: 'a1', decision: 'rejected' }),
    ).rejects.toThrow('教师取消了实验室写入')
    expect(mocks.decide).not.toHaveBeenCalled()
  })

  it('已处理过的申请不能再审批,也不弹确认', async () => {
    await expect(
      exec(labDecideApplicationTool, { id: 'a2', decision: 'rejected' }),
    ).rejects.toThrow('已处理过')
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.decide).not.toHaveBeenCalled()
  })

  it('没有这条申请:报错,不弹确认', async () => {
    await expect(
      exec(labDecideApplicationTool, { id: 'nope', decision: 'approved' }),
    ).rejects.toThrow('没有找到实验申请 nope')
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('实验室关着时拒绝', async () => {
    mocks.labEnabled = false
    await expect(exec(labDecideApplicationTool, { id: 'a1', decision: 'approved' })).rejects.toThrow(
      '实验室已在设置里关闭',
    )
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.decide).not.toHaveBeenCalled()
  })
})

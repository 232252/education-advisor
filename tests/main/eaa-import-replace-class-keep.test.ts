// =============================================================
// batch 164 — 花名册导入 replace_class 误伤"导入失败的名单内学生"
//
// 缺陷:importStudentsTool 的 replace_class 分支用
//   keep = 新增成功 + 已存在并更新成功
// 作为"保留名单",然后把班里其余学生移出班级。名单内的学生若因瞬时错误
// (add-student 失败 / 分班失败 / 档案写入失败)没能进 keep,会被当成"名单外"
// **移出班级** —— 教师只看到失败计数,班级成员却被悄悄改动(纠正错导名单时
// 最危险:一次网络抖动就把几个学生踢出班)。
//
// 契约:keep 必须取"本次名单解析出的全部姓名"(含失败/跳重者),只有真正不在
// 名单里的学生才移出班级。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '/tmp', isPackaged: false },
}))
vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn(), setLogLevel: vi.fn() }))

const mocks = vi.hoisted(() => ({
  classes: [] as Array<{ id: string; class_id: string; name: string; archived: boolean }>,
  execute: vi.fn(),
  applyProfile: vi.fn(),
  registerPrivacy: vi.fn(),
  invalidateClassContext: vi.fn(),
}))

vi.mock('../../src/main/services/class-service', () => ({
  classService: { list: () => mocks.classes },
}))
vi.mock('../../src/main/services/eaa-bridge', () => ({ eaaBridge: { execute: mocks.execute } }))
vi.mock('../../src/main/services/profile-import', () => ({
  applyStudentRosterProfile: mocks.applyProfile,
  registerRosterPrivacy: mocks.registerPrivacy,
  isAlreadyExistsError: (stderr: string) => stderr.includes('已存在'),
}))
vi.mock('../../src/main/services/agent/class-context', () => ({
  invalidateClassContextCache: mocks.invalidateClassContext,
}))
vi.mock('../../src/main/ipc/students/excel-import', () => ({
  validateExcelFilePath: () => ({ ok: true }),
  readExcelSheets: () => [],
  parseStudentImportSheets: () => ({ success: true, rows: [], errors: [], sheets_used: [] }),
  buildClassIndex: () => ({}),
}))

import { importStudentsTool } from '../../src/main/services/eaa/tools/class-tools'

const CLASS_ID = 'G10-1'

function setupEaa(opts: {
  students: Array<{ name: string; class_id?: string | null; status?: string }>
  failAdd?: string[]
}) {
  mocks.execute.mockImplementation(async (cmd: { command: string; args: string[] }) => {
    if (cmd.command === 'list-students') {
      return { success: true, data: { students: opts.students } }
    }
    if (cmd.command === 'add-student') {
      const name = cmd.args[0] as string
      if (opts.failAdd?.includes(name)) {
        return { success: false, stderr: 'EAA_EMPTY_STDOUT', data: null }
      }
      return { success: true, data: null }
    }
    if (cmd.command === 'set-student-meta') {
      return { success: true, data: null }
    }
    return { success: true, data: null }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classes = [{ id: 'c1', class_id: CLASS_ID, name: '高一1班', archived: false }]
  mocks.applyProfile.mockResolvedValue({ written: true })
  mocks.registerPrivacy.mockResolvedValue(undefined)
})

describe('importStudentsTool — replace_class 名单保留语义', () => {
  it('名单内但导入失败的学生不得被移出班级', async () => {
    setupEaa({
      // 班里现有:张三(名单内)、王五(名单外)
      students: [
        { name: '张三', class_id: CLASS_ID },
        { name: '王五', class_id: CLASS_ID },
      ],
      failAdd: ['张三'],
    })
    const result = (await importStudentsTool.execute(
      'call-1',
      {
        class_id: CLASS_ID,
        students: [{ name: '张三' }, { name: '李四' }],
        replace_class: true,
      } as never,
      undefined,
    )) as { content: Array<{ text: string }>; details?: unknown }

    const payload = JSON.parse(result.content[0]?.text ?? '{}') as {
      unassigned_from_class?: string[]
      failed?: Array<{ name: string }>
    }
    // 张三在名单内(虽然导入失败) → 不得移出班级
    expect(payload.unassigned_from_class ?? []).not.toContain('张三')
    // 王五不在名单 → 正常移出
    expect(payload.unassigned_from_class ?? []).toContain('王五')
    // 失败被如实报告
    expect((payload.failed ?? []).map((f) => f.name)).toContain('张三')
  })

  it('名单全部成功时行为不变(回归锚):名单外学生被移出', async () => {
    setupEaa({
      students: [
        { name: '李四', class_id: CLASS_ID },
        { name: '王五', class_id: CLASS_ID },
      ],
    })
    const result = (await importStudentsTool.execute(
      'call-1',
      { class_id: CLASS_ID, students: [{ name: '李四' }], replace_class: true } as never,
      undefined,
    )) as { content: Array<{ text: string }> }
    const payload = JSON.parse(result.content[0]?.text ?? '{}') as {
      unassigned_from_class?: string[]
    }
    expect(payload.unassigned_from_class).toEqual(['王五'])
  })
})

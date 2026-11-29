// =============================================================
// batch 267 — EAA 班级工具(建班 / 改班 / 存档 / 恢复 / 导入花名册)的行为测试
//
// 此前这组工具只有「replace_class 不误伤名单内学生」(batch164)与恢复班级各一条用例,建班 / 改班 /
// 存档 / 导入的主路径、各条失败分支都没被直接断言过(覆盖率盘点:129 个分支没盖)。
// 顺带照出的缺陷:listActiveStudents() 把「list-students 失败」当成「没有学生」——
//   ① replace_class 的移出那一步拿不到本班名单 → 一个人都不移,结果里也不提,Agent 照样报「导入完成」;
//   ② 导入前的「已存在名单」拿不到 → Excel 预览里的「已存在」标记全错(全标成新增)。
// 契约:拿不到现有学生名单就不导入(动数据之前先停);移出那一步失败要进 failed 名单。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

interface ClassRecord {
  id: string
  class_id: string
  name: string
  grade?: string
  teacher?: string
  note?: string
  archived: boolean
}

const mocks = vi.hoisted(() => ({
  classes: [] as ClassRecord[],
  nextId: 1,
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  execute: vi.fn(),
  applyProfile: vi.fn(),
  registerPrivacy: vi.fn(),
  invalidateClassContext: vi.fn(),
}))

vi.mock('../../src/main/services/class-service', () => ({
  classService: {
    list: () => mocks.classes.map((c) => ({ ...c })),
    create: mocks.create,
    update: mocks.update,
    archive: mocks.archive,
    restore: mocks.restore,
  },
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

import {
  archiveClassTool,
  createClassTool,
  importStudentsTool,
  listClassesTool,
  restoreClassTool,
  updateClassTool,
} from '../../src/main/services/eaa/tools/class-tools'

const CLASS_ID = 'G10-1'

type Payload = Record<string, any>
function payloadOf(result: unknown): Payload {
  const content = (result as { content: Array<{ type: string; text?: string }> }).content
  return JSON.parse(content[0]?.text ?? '{}') as Payload
}
function summaryOf(result: unknown): string {
  return ((result as { details?: { summary?: string } }).details ?? {}).summary ?? ''
}

/** 假的班级库:建 / 改 / 存档 / 恢复都真改 mocks.classes */
function installClassService() {
  mocks.create.mockImplementation((input: Partial<ClassRecord>) => {
    const record: ClassRecord = {
      id: `c${mocks.nextId++}`,
      class_id: input.class_id ?? '',
      name: input.name ?? '',
      grade: input.grade,
      teacher: input.teacher,
      note: input.note,
      archived: false,
    }
    mocks.classes.push(record)
    return { success: true, data: { ...record } }
  })
  mocks.update.mockImplementation((id: string, patch: Partial<ClassRecord>) => {
    const record = mocks.classes.find((c) => c.id === id)
    if (!record) return { success: false, error: '班级不存在' }
    Object.assign(record, patch)
    return { success: true, data: { ...record } }
  })
  const flip = (id: string, archived: boolean) => {
    const record = mocks.classes.find((c) => c.id === id)
    if (!record) return { success: false, error: '班级不存在' }
    record.archived = archived
    return { success: true, data: { ...record } }
  }
  mocks.archive.mockImplementation((id: string) => flip(id, true))
  mocks.restore.mockImplementation((id: string) => flip(id, false))
}

/** 假的 EAA:学生名单由 listStudents 给出;add / set-meta 一律成功 */
function installEaa(listStudents: () => Promise<unknown> = async () => ({ success: true, data: { students: [] } })) {
  mocks.execute.mockImplementation(async (cmd: { command: string; args?: string[] }) => {
    if (cmd.command === 'list-students') return listStudents()
    return { success: true, data: null }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.classes = [{ id: 'c1', class_id: CLASS_ID, name: '高一1班', grade: '高一', archived: false }]
  mocks.nextId = 2
  installClassService()
  installEaa()
  mocks.applyProfile.mockResolvedValue({ written: true })
  mocks.registerPrivacy.mockResolvedValue(undefined)
})

describe('eaa_list_classes / eaa_create_class', () => {
  it('列班级:编号 / 显示名 / 年级 / 班主任 / 是否存档,缺的字段是空串', async () => {
    const result = payloadOf(await listClassesTool.execute('t', {} as never, undefined))
    expect(result.total).toBe(1)
    expect(result.classes).toEqual([
      { class_id: CLASS_ID, name: '高一1班', grade: '高一', teacher: '', archived: false },
    ])
  })

  it('建班:编号按「年级 + 班号」自动生成', async () => {
    const result = payloadOf(await createClassTool.execute('t', { name: '高三5班' } as never, undefined))
    expect(result.created).toBe(true)
    expect(result.class_id).toBe('G12-5')
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ class_id: 'G12-5', name: '高三5班', grade: '高三' }),
    )
    expect(mocks.invalidateClassContext).toHaveBeenCalledTimes(1)
  })

  it('建班:显式给的 class_id 优先;班主任 / 备注去空白后保存', async () => {
    const result = payloadOf(
      await createClassTool.execute(
        't',
        { name: '高二3班', class_id: ' G11-3 ', teacher: ' 张老师 ', note: ' 实验班 ' } as never,
        undefined,
      ),
    )
    expect(result.class_id).toBe('G11-3')
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ class_id: 'G11-3', teacher: '张老师', note: '实验班' }),
    )
  })

  it('建班:同名或同编号的未存档班级已存在 → 返回已有班级,不重复创建', async () => {
    const byName = payloadOf(await createClassTool.execute('t', { name: '高一1班' } as never, undefined))
    expect(byName).toMatchObject({ created: false, already_exists: true, class_id: CLASS_ID })
    expect(mocks.create).not.toHaveBeenCalled()

    const byId = payloadOf(await createClassTool.execute('t', { name: '别的名字', class_id: CLASS_ID } as never, undefined))
    expect(byId).toMatchObject({ created: false, already_exists: true })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('建班:同名班级已存档 → 可以新建;名字为空 → 拒绝;建班失败 → 带原因抛出', async () => {
    mocks.classes[0] = { ...mocks.classes[0], archived: true }
    const again = payloadOf(await createClassTool.execute('t', { name: '高一1班' } as never, undefined))
    expect(again.created).toBe(true)

    await expect(createClassTool.execute('t', { name: '   ' } as never, undefined)).rejects.toThrow(
      /班级名称不能为空/,
    )

    // classService 的方法是同步的:这里要用同步的替身,不能用 mockResolvedValueOnce
    mocks.create.mockImplementationOnce(() => ({ success: false, error: '数据库只读' }))
    await expect(createClassTool.execute('t', { name: '高一9班' } as never, undefined)).rejects.toThrow(
      /数据库只读/,
    )
  })
})

describe('eaa_update_class / eaa_archive_class / eaa_restore_class', () => {
  it('改班:班级不存在 → 点名;成功后返回改后的班级', async () => {
    await expect(updateClassTool.execute('t', { class_id: 'G9-9', teacher: 'x' } as never, undefined)).rejects.toThrow(
      /G9-9.*不存在/,
    )

    const result = payloadOf(
      await updateClassTool.execute('t', { class_id: CLASS_ID, teacher: '李老师' } as never, undefined),
    )
    expect(mocks.update).toHaveBeenCalledWith('c1', expect.objectContaining({ teacher: '李老师' }))
    expect(result).toMatchObject({ class_id: CLASS_ID, teacher: '李老师' })
  })

  it('改班:服务报失败 → 带原因抛出', async () => {
    mocks.update.mockImplementationOnce(() => ({ success: false, error: '名称重复' }))
    await expect(updateClassTool.execute('t', { class_id: CLASS_ID, name: 'x' } as never, undefined)).rejects.toThrow(
      /名称重复/,
    )
  })

  it('存档:没向教师复述(confirm 不为 true)→ 拒绝;复述后存档', async () => {
    await expect(
      archiveClassTool.execute('t', { class_id: CLASS_ID, confirm: false } as never, undefined),
    ).rejects.toThrow(/复述/)
    expect(mocks.archive).not.toHaveBeenCalled()

    const result = payloadOf(
      await archiveClassTool.execute('t', { class_id: CLASS_ID, confirm: true } as never, undefined),
    )
    expect(result).toEqual({ class_id: CLASS_ID, archived: true })
    expect(mocks.archive).toHaveBeenCalledWith('c1')
    expect(mocks.invalidateClassContext).toHaveBeenCalledTimes(1)
  })

  it('恢复:本来就在日常列表里 → 不动;已存档 → 恢复', async () => {
    const active = payloadOf(await restoreClassTool.execute('t', { class_id: CLASS_ID } as never, undefined))
    expect(active).toMatchObject({ archived: false, already_active: true })
    expect(mocks.restore).not.toHaveBeenCalled()

    mocks.classes[0] = { ...mocks.classes[0], archived: true }
    const restored = payloadOf(await restoreClassTool.execute('t', { class_id: CLASS_ID } as never, undefined))
    expect(restored).toMatchObject({ archived: false, restored: true })
    expect(mocks.restore).toHaveBeenCalledWith('c1')
  })
})

describe('eaa_import_students', () => {
  const run = (params: Record<string, unknown>) =>
    importStudentsTool.execute('t', params as never, undefined)

  it('班级不存在 → 不导入', async () => {
    await expect(run({ class_id: 'G9-9', names: ['张三'] })).rejects.toThrow(/不存在/)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('dry_run:只预览,不写任何东西', async () => {
    const result = payloadOf(await run({ class_id: CLASS_ID, names: ['张三', '李四'], dry_run: true }))
    expect(result).toMatchObject({ dry_run: true, source: 'names', count: 2, names: ['张三', '李四'] })
    expect(mocks.execute.mock.calls.map((c) => (c[0] as { command: string }).command)).toEqual(['list-students'])
  })

  it('按名单导入:新增的分班并写档案;名单内重名跳过;已存在的只分班', async () => {
    mocks.execute.mockImplementation(async (cmd: { command: string; args?: string[] }) => {
      if (cmd.command === 'list-students') return { success: true, data: { students: [] } }
      if (cmd.command === 'add-student' && cmd.args?.[0] === '王五') {
        return { success: false, stderr: '学生已存在', data: null }
      }
      return { success: true, data: null }
    })
    const result = payloadOf(await run({ class_id: CLASS_ID, names: ['张三', '李四', '张三', '王五'] }))

    expect(result.imported_names).toEqual(['张三', '李四'])
    expect(result.assigned_existing_names).toEqual(['王五'])
    expect(result.skipped_duplicates).toEqual(['张三'])
    expect(result.failed).toEqual([])
    const setMeta = mocks.execute.mock.calls.filter((c) => (c[0] as { command: string }).command === 'set-student-meta')
    expect(setMeta.map((c) => (c[0] as { args: string[] }).args)).toEqual([
      ['张三', '--class-id', CLASS_ID],
      ['李四', '--class-id', CLASS_ID],
      ['王五', '--class-id', CLASS_ID],
    ])
    expect(mocks.applyProfile).toHaveBeenCalledTimes(3)
    expect(mocks.invalidateClassContext).toHaveBeenCalledTimes(1)
  })

  it('添加失败(不是「已存在」)→ 进 failed 并带原因;分班失败 → 说出「已添加但分班失败」', async () => {
    mocks.execute.mockImplementation(async (cmd: { command: string; args?: string[] }) => {
      if (cmd.command === 'list-students') return { success: true, data: { students: [] } }
      if (cmd.command === 'add-student' && cmd.args?.[0] === '赵六') {
        return { success: false, stderr: 'EAA_EMPTY_STDOUT', data: null }
      }
      if (cmd.command === 'set-student-meta' && cmd.args?.[0] === '钱七') {
        return { success: false, stderr: '班级不存在', data: null }
      }
      return { success: true, data: null }
    })
    const result = payloadOf(await run({ class_id: CLASS_ID, names: ['赵六', '钱七', '孙八'] }))
    expect(result.failed).toEqual([
      { name: '赵六', error: 'EAA_EMPTY_STDOUT' },
      { name: '钱七', error: '已添加但分班失败: 班级不存在' },
    ])
    expect(result.imported_names).toEqual(['孙八'])
    expect(summaryOf(await run({ class_id: CLASS_ID, names: ['孙八'] }))).toContain('新增 1 人')
  })

  it('导入前拿不到现有学生名单 → 不导入,一个学生都不动', async () => {
    installEaa(async () => ({ success: false, stderr: 'EAA_BUSY', data: null }))
    await expect(run({ class_id: CLASS_ID, names: ['张三'] })).rejects.toThrow(/EAA_BUSY/)
    const commands = mocks.execute.mock.calls.map((c) => (c[0] as { command: string }).command)
    expect(commands).toEqual(['list-students'])
  })

  it('replace_class:移出那一步拿不到本班名单 → 进 failed 名单,不假装完成', async () => {
    let lists = 0
    installEaa(async () => {
      lists += 1
      // 导入前那一次拿得到(空的);移出前那一次失败
      return lists === 1 ? { success: true, data: { students: [] } } : { success: false, stderr: 'EAA_BUSY', data: null }
    })
    const result = await run({ class_id: CLASS_ID, names: ['张三'], replace_class: true })
    expect(payloadOf(result).unassigned_from_class).toEqual([])
    expect(payloadOf(result).failed).toEqual([
      expect.objectContaining({ error: expect.stringContaining('EAA_BUSY') }),
    ])
    expect(summaryOf(result)).toContain('失败 1 人')
  })
})

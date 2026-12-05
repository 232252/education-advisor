import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileTmpDir } from './helpers/temp-dir'

const mocks = vi.hoisted(() => ({ labEnabled: true }))

vi.mock('electron', async () =>
  (await import('./helpers/electron-mock')).electronMock({
    extra: { ipcMain: { handle: vi.fn(), on: vi.fn() } },
  }),
)
// 申请服务本身不碰台账命令:实验目录经依赖注入读,这里把桥接层整体替掉。
vi.mock('../../src/main/services/eaa-bridge', () => ({
  eaaBridge: { getDataDir: vi.fn(() => 'C:/app-data'), execute: vi.fn() },
}))
vi.mock('../../src/main/services/settings-service', () => ({
  settingsService: { getSettings: () => ({ general: { labEnabled: mocks.labEnabled } }) },
}))

import {
  LabApplicationError,
  LabApplicationsService,
  MAX_LAB_APPLICATIONS,
} from '../../src/main/services/lab/applications-service'

const catalog = [
  { id: 'exp-1', name: '探究凸透镜成像', tag: '八年级物理' },
  { id: 'exp-2', name: '二氧化碳制取', tag: '初中' },
]

let dir: string
let file: string
let clock: number

function makeService(readCatalog = vi.fn(async () => catalog)): {
  service: LabApplicationsService
  readCatalog: ReturnType<typeof vi.fn>
} {
  const service = new LabApplicationsService({
    readCatalog,
    filePath: () => file,
    now: () => new Date(clock),
  })
  return { service, readCatalog }
}

async function statusOf(promise: Promise<unknown>): Promise<LabApplicationError> {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  )
  expect(error).toBeInstanceOf(LabApplicationError)
  return error as LabApplicationError
}

beforeEach(() => {
  mocks.labEnabled = true
  dir = path.join(fileTmpDir(), `lab-applications-${Date.now()}-${Math.random()}`)
  file = path.join(dir, 'lab', 'applications.json')
  clock = Date.parse('2026-12-05T08:00:00.000Z')
})

afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
})

describe('LabApplicationsService', () => {
  it('提交:校验后落盘到台账目录旁的 applications.json,新的在前,并通知订阅方', async () => {
    const { service, readCatalog } = makeService()
    const events: unknown[] = []
    service.onChange((event) => events.push(event))

    const first = await service.submit({
      applicantName: ' 测试甲 ',
      contact: 'teacher-a@example.com',
      useTime: '周四下午',
      className: '八(2)班',
      experimentIds: ['exp-1', 'exp-2', 'exp-1'],
      extraExperiments: [' 自制电磁铁 ', '', '光的三原色'],
      notes: '需要两间实验室。\n谢谢',
    })
    expect(first).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      applicantName: '测试甲',
      experimentIds: ['exp-1', 'exp-2'],
      experimentNames: ['探究凸透镜成像', '二氧化碳制取'],
      extraExperiments: ['自制电磁铁', '光的三原色'],
      status: 'pending',
      createdAt: '2026-12-05T08:00:00.000Z',
      decidedAt: null,
      decideNote: '',
    })
    clock += 1000
    const second = await service.submit({ applicantName: '测试乙', experimentIds: ['exp-2'] })

    expect(await service.list()).toEqual([second, first])
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      schemaVersion: number
      applications: Array<{ id: string }>
    }
    expect(stored.schemaVersion).toBe(1)
    expect(stored.applications.map((row) => row.id)).toEqual([second.id, first.id])
    expect(events).toEqual([
      { reason: 'submitted', id: first.id },
      { reason: 'submitted', id: second.id },
    ])
    // 目录只读了一次/每条提交一次,都是「读」,不触发任何台账写入
    expect(readCatalog).toHaveBeenCalledTimes(2)
    // 申请目录对外只有 id / 名称 / 标签
    expect(await service.catalog()).toEqual(catalog)
  })

  it('目录在申请人打开页面后变过:仍在目录里的照常记,其余不硬塞名称', async () => {
    const { service } = makeService()
    const application = await service.submit({
      applicantName: '测试甲',
      experimentIds: ['exp-1', 'removed-id', '../lab.json'],
      extraExperiments: ['新实验'],
    })
    expect(application.experimentIds).toEqual(['exp-1'])
    expect(application.experimentNames).toEqual(['探究凸透镜成像'])
    expect(application.extraExperiments).toEqual(['新实验'])
  })

  it('不合规的提交一律 400,且不落盘', async () => {
    const { service } = makeService()
    const bad: Array<[unknown, string]> = [
      ['not an object', '必须是对象'],
      [[], '必须是对象'],
      [{ applicantName: '   ', experimentIds: ['exp-1'] }, '申请人姓名'],
      [{ applicantName: 42, experimentIds: ['exp-1'] }, '必须是文本'],
      [{ applicantName: '测试甲' }, '至少选择一个要做的实验'],
      [{ applicantName: '测试甲', experimentIds: ['removed-id'] }, '已不在目录里'],
      [{ applicantName: '测试甲', experimentIds: ['exp-1'], extraExperiments: '光的三原色' }, '必须是列表'],
      [{ applicantName: '测试甲', experimentIds: ['exp-1'], notes: {} }, '必须是文本'],
    ]
    for (const [input, message] of bad) {
      const error = await statusOf(service.submit(input))
      expect(error.status).toBe(400)
      expect(error.code).toBe('invalid_application')
      expect(error.message).toContain(message)
    }
    const tooMany = await statusOf(
      service.submit({ applicantName: '测试甲', experimentIds: Array.from({ length: 51 }, (_, i) => `e${i}`) }),
    )
    expect(tooMany.message).toContain('最多 50 项')
    await expect(fs.promises.stat(file)).rejects.toThrow()
  })

  it('超长与带控制字符的字段被裁剪 / 清洗(内容来自外网申请人)', async () => {
    const { service } = makeService()
    const application = await service.submit({
      applicantName: `测\u0000试\u001f甲`,
      contact: 'a'.repeat(100),
      className: '八年级\u0000(2)班',
      useTime: '周\u0007四',
      notes: `第一行\r\n第二行\u001b[31m红\u0000字\u0007`,
      experimentIds: ['exp-1'],
    })
    expect(application.applicantName).toBe('测试甲')
    expect(application.contact).toHaveLength(60)
    expect(application.className).toBe('八年级(2)班')
    expect(application.useTime).toBe('周四')
    expect(application.notes).toBe('第一行\n第二行[31m红字')
    // 未知字段不报错(申请页比桌面端新时不至于提交不了),也不落盘
    const extra = await service.submit({ applicantName: '测试乙', experimentIds: ['exp-1'], future: 1 })
    expect(extra).not.toHaveProperty('future')
  })

  it('审批:通过 / 退回 / 改判都记时间与备注;同值重复提交是空操作;不存在回 404', async () => {
    const { service } = makeService()
    const events: unknown[] = []
    service.onChange((event) => events.push(event))
    const application = await service.submit({ applicantName: '测试甲', experimentIds: ['exp-1'] })

    clock += 60_000
    const approved = await service.decide(application.id, 'approved', ' 周四可用 ')
    expect(approved).toMatchObject({
      status: 'approved',
      decidedAt: '2026-12-05T08:01:00.000Z',
      decideNote: '周四可用',
    })
    // 同样的结论 + 备注:不再写盘、不再通知
    const again = await service.decide(application.id, 'approved', '周四可用')
    expect(again).toEqual(approved)
    expect(events).toHaveLength(2)

    const rejected = await service.decide(application.id, 'rejected')
    expect(rejected).toMatchObject({ status: 'rejected', decideNote: '' })
    expect((await statusOf(service.decide('missing-id', 'approved'))).status).toBe(404)

    // 另一个实例从盘上读:说明已经持久化
    const reloaded = await makeService().service.list()
    expect(reloaded[0]).toMatchObject({ id: application.id, status: 'rejected' })
  })

  it('删除后不可再审批;不存在回 404', async () => {
    const { service } = makeService()
    const application = await service.submit({ applicantName: '测试甲', experimentIds: ['exp-1'] })
    await service.remove(application.id)
    expect(await service.list()).toEqual([])
    await expect(service.decide(application.id, 'approved')).rejects.toThrow('不存在')
    await expect(service.remove(application.id)).rejects.toThrow('不存在')
  })

  it('实验室在设置里关闭:列表 / 目录 / 提交 / 审批 / 删除一律 409 lab_disabled', async () => {
    const { service } = makeService()
    const application = await service.submit({ applicantName: '测试甲', experimentIds: ['exp-1'] })
    mocks.labEnabled = false
    for (const promise of [
      service.list(),
      service.catalog(),
      service.submit({ applicantName: '测试乙', experimentIds: ['exp-1'] }),
      service.decide(application.id, 'approved'),
      service.remove(application.id),
    ]) {
      const error = await statusOf(promise)
      expect(error.status).toBe(409)
      expect(error.code).toBe('lab_disabled')
      expect(error.message).toContain('实验室已在设置里关闭')
    }
  })

  it('申请记录到上限时提示清理,不悄悄丢旧申请', async () => {
    const { service } = makeService()
    const rows = Array.from({ length: MAX_LAB_APPLICATIONS }, (_, index) => ({
      id: `old-${index}`,
      applicantName: `测试${index}`,
      contact: '',
      useTime: '',
      className: '',
      experimentIds: [],
      experimentNames: [],
      extraExperiments: ['旧实验'],
      notes: '',
      status: 'approved',
      createdAt: '2026-01-01T00:00:00.000Z',
      decidedAt: null,
      decideNote: '',
    }))
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(file, JSON.stringify({ schemaVersion: 1, applications: rows }))
    const error = await statusOf(service.submit({ applicantName: '测试甲', experimentIds: ['exp-1'] }))
    expect(error.status).toBe(409)
    expect(error.code).toBe('applications_full')
    expect(await service.list()).toHaveLength(MAX_LAB_APPLICATIONS)
  })

  it('文件损坏或结构不对时按空列表处理;坏行跳过', async () => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(file, '{not json')
    expect(await makeService().service.list()).toEqual([])

    await fs.promises.writeFile(
      file,
      JSON.stringify({
        schemaVersion: 1,
        applications: [
          { id: 'ok-1', applicantName: '测试甲', status: 'pending' },
          { id: 'bad-status', applicantName: '测试乙', status: 'who-knows' },
          { id: 7 },
        ],
      }),
    )
    expect((await makeService().service.list()).map((row) => row.id)).toEqual(['ok-1'])
  })

  it('退订后不再收到通知;监听器抛错不影响提交、落盘与其余监听器', async () => {
    const { service } = makeService()
    const seen: unknown[] = []
    const unsubscribe = service.onChange(() => {
      throw new Error('listener exploded')
    })
    service.onChange((event) => seen.push(event))
    const application = await service.submit({ applicantName: '测试甲', experimentIds: ['exp-1'] })
    expect(seen).toEqual([{ reason: 'submitted', id: application.id }])
    unsubscribe()
    await service.remove(application.id)
    // 抛错的那个已退订;仍在订阅的那个照常收到删除事件,说明它没被拖累
    expect(seen).toEqual([
      { reason: 'submitted', id: application.id },
      { reason: 'deleted', id: application.id },
    ])
  })
})

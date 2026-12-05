// =============================================================
// lab-applications-service — 实验申请(主进程持有)
//
// 申请人经中继上的一次性链接提交「要做的实验」;教师在本机审批。
// 申请存 <数据目录>/lab/applications.json(原子写),**不写台账 lab.json**——
// 台账只由 Rust `eaa lab` 写(ADR 0011),申请是台账之外的流程数据。
// 正文来自外网申请人,按不可信输入处理:类型、长度、字符都收口在这里。
// =============================================================

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { LabData } from '@shared/api/lab'
import type {
  LabApplication,
  LabApplicationStatus,
  LabApplicationsChangedEvent,
  LabApplyCatalogEntry,
} from '@shared/api/lab-applications'
import { LAB_APPLICATION_LIMITS } from '@shared/api/lab-applications'
import { atomicWrite } from '../../utils/atomic-write'
import { readJsonOr } from '../../utils/json-file'
import { eaaBridge } from '../eaa-bridge'
import { isLabEnabled, LAB_DISABLED_MESSAGE } from './lab-switch'

/** 留够一个学年的量;到了上限提示清理,而不是悄悄丢旧申请。 */
export const MAX_LAB_APPLICATIONS = 5000

/** 带状态码与问题码的错误:网关据此回给申请页,IPC 据此回给教师。 */
export class LabApplicationError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message)
    this.name = 'LabApplicationError'
  }
}

function invalid(message: string): LabApplicationError {
  return new LabApplicationError(message, 400, 'invalid_application')
}

function labDisabled(): LabApplicationError {
  return new LabApplicationError(LAB_DISABLED_MESSAGE, 409, 'lab_disabled')
}

export interface LabApplicationsDeps {
  /** 台账里的实验目录(只读);台账还没初始化时给空数组 */
  readCatalog: () => Promise<LabApplyCatalogEntry[]>
  /** 申请落盘路径;延迟到用时再解析(数据目录晚于模块加载才确定) */
  filePath: () => string
  now?: () => Date
}

interface StoredFile {
  schemaVersion: 1
  applications: LabApplication[]
}

const STATUSES: readonly LabApplicationStatus[] = ['pending', 'approved', 'rejected']

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** 单行文本:去掉控制字符,再按字符(不是 UTF-16 单元)截断。 */
function singleLine(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw invalid(`${field} 必须是文本`)
  const cleaned = [...value].filter((character) => {
    const code = character.charCodeAt(0)
    return code >= 32 && code !== 127
  })
  return clip(cleaned.join('').trim(), max)
}

/** 多行文本(备注):保留换行与制表,其余控制字符去掉。 */
function multiLine(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw invalid(`${field} 必须是文本`)
  const cleaned = [...value.replace(/\r\n?/g, '\n')].filter((character) => {
    const code = character.charCodeAt(0)
    return code >= 32 || character === '\n' || character === '\t'
  })
  return clip(cleaned.join('').trim(), max)
}

/** 按字符截断(不把 emoji 之类的代理对切成两半)。 */
function clip(value: string, max: number): string {
  return [...value].slice(0, max).join('')
}

function stringList(value: unknown, field: string, maxItems: number): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw invalid(`${field} 必须是列表`)
  if (value.length > maxItems) throw invalid(`${field} 一次最多 ${maxItems} 项`)
  return value.map((entry) => {
    if (typeof entry !== 'string') throw invalid(`${field} 里只能放文本`)
    return entry
  })
}

/** 与台账 id 同一口径:不含路径分隔符与控制字符,长度 1–128。 */
function isExperimentId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 128 &&
    value.trim() === value &&
    value !== '.' &&
    value !== '..' &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0)
      return code <= 31 || code === 127 || '/\\:*?"<>|'.includes(character)
    })
  )
}

function normalizeStored(value: unknown): LabApplication[] {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.applications)) return []
  const applications: LabApplication[] = []
  for (const row of value.applications) {
    if (!isRecord(row) || typeof row.id !== 'string' || typeof row.applicantName !== 'string') {
      continue
    }
    if (!STATUSES.includes(row.status as LabApplicationStatus)) continue
    applications.push({
      id: row.id,
      applicantName: row.applicantName,
      contact: typeof row.contact === 'string' ? row.contact : '',
      useTime: typeof row.useTime === 'string' ? row.useTime : '',
      className: typeof row.className === 'string' ? row.className : '',
      experimentIds: Array.isArray(row.experimentIds)
        ? row.experimentIds.filter((id): id is string => typeof id === 'string')
        : [],
      experimentNames: Array.isArray(row.experimentNames)
        ? row.experimentNames.filter((name): name is string => typeof name === 'string')
        : [],
      extraExperiments: Array.isArray(row.extraExperiments)
        ? row.extraExperiments.filter((name): name is string => typeof name === 'string')
        : [],
      notes: typeof row.notes === 'string' ? row.notes : '',
      status: row.status as LabApplicationStatus,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
      decidedAt: typeof row.decidedAt === 'string' ? row.decidedAt : null,
      decideNote: typeof row.decideNote === 'string' ? row.decideNote : '',
    })
  }
  return applications
}

async function readCatalogFromLedger(): Promise<LabApplyCatalogEntry[]> {
  try {
    const result = await eaaBridge.execute<LabData>({
      command: 'lab',
      args: ['get'],
      timeout: 30_000,
    })
    if (!result.success) return []
    const experiments = (result.data as LabData | undefined)?.experiments
    if (!Array.isArray(experiments)) return []
    return experiments.map((experiment) => ({
      id: experiment.id,
      name: experiment.name,
      tag: experiment.tag,
    }))
  } catch {
    // 台账还没初始化或读不出来:申请人仍可在「其他实验」里填写
    return []
  }
}

export class LabApplicationsService {
  private queue: Promise<unknown> = Promise.resolve()
  private cache: LabApplication[] | null = null
  private listeners = new Set<(event: LabApplicationsChangedEvent) => void>()

  constructor(private readonly deps: LabApplicationsDeps) {}

  /** 订阅申请变化;返回退订函数。监听器抛错不影响落盘与其余监听器。 */
  onChange(listener: (event: LabApplicationsChangedEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: LabApplicationsChangedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        /* 监听器的问题不回灌到提交路径 */
      }
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private requireEnabled(): void {
    if (!isLabEnabled()) throw labDisabled()
  }

  /** 申请页能看到的实验目录:只有 id / 名称 / 标签。 */
  async catalog(): Promise<LabApplyCatalogEntry[]> {
    this.requireEnabled()
    return this.deps.readCatalog()
  }

  /** 全部申请,新的在前。 */
  list(): Promise<LabApplication[]> {
    return this.enqueue(async () => {
      this.requireEnabled()
      // 给调用方副本:缓存是本模块的唯一事实来源,不能被外面改掉。
      return [...(await this.load())]
    })
  }

  /** 申请人提交(正文经中继转来,按不可信输入校验)。 */
  submit(input: unknown): Promise<LabApplication> {
    return this.enqueue(async () => {
      this.requireEnabled()
      if (!isRecord(input)) throw invalid('申请内容必须是对象')
      const applicantName = singleLine(
        input.applicantName,
        'applicantName',
        LAB_APPLICATION_LIMITS.applicantName,
      )
      if (!applicantName) throw invalid('请填写申请人姓名')
      const experimentIds = [
        ...new Set(
          stringList(
            input.experimentIds,
            'experimentIds',
            LAB_APPLICATION_LIMITS.experimentIds,
          ).filter(isExperimentId),
        ),
      ]
      const extraExperiments = stringList(
        input.extraExperiments,
        'extraExperiments',
        LAB_APPLICATION_LIMITS.extraExperiments,
      )
        .map((line) =>
          singleLine(line, 'extraExperiments', LAB_APPLICATION_LIMITS.extraExperimentLine),
        )
        .filter(Boolean)
      if (!experimentIds.length && !extraExperiments.length) {
        throw invalid('请至少选择一个要做的实验,或填写其他要做的实验')
      }

      const catalog = await this.deps.readCatalog()
      const names = new Map(catalog.map((entry) => [entry.id, entry.name]))
      // 目录在申请人打开页面之后可能变过:仍在目录里的照常记,其余不硬塞名称。
      const knownIds = experimentIds.filter((id) => names.has(id))
      if (!knownIds.length && !extraExperiments.length) {
        throw invalid('所选实验已不在目录里,请刷新页面后重试')
      }

      const applications = await this.load()
      if (applications.length >= MAX_LAB_APPLICATIONS) {
        throw new LabApplicationError(
          `申请记录已满(${MAX_LAB_APPLICATIONS} 条),请先删除旧申请`,
          409,
          'applications_full',
        )
      }
      const application: LabApplication = {
        id: randomUUID(),
        applicantName,
        contact: singleLine(input.contact, 'contact', LAB_APPLICATION_LIMITS.contact),
        useTime: singleLine(input.useTime, 'useTime', LAB_APPLICATION_LIMITS.useTime),
        className: singleLine(input.className, 'className', LAB_APPLICATION_LIMITS.className),
        experimentIds: knownIds,
        experimentNames: knownIds.map((id) => names.get(id) ?? ''),
        extraExperiments,
        notes: multiLine(input.notes, 'notes', LAB_APPLICATION_LIMITS.notes),
        status: 'pending',
        createdAt: (this.deps.now ?? (() => new Date()))().toISOString(),
        decidedAt: null,
        decideNote: '',
      }
      await this.persist([application, ...applications])
      this.emit({ reason: 'submitted', id: application.id })
      return application
    })
  }

  /** 通过 / 退回;已处理过的可以改判。 */
  decide(id: unknown, decision: unknown, note?: unknown): Promise<LabApplication> {
    return this.enqueue(async () => {
      this.requireEnabled()
      if (typeof id !== 'string' || !id) throw invalid('缺少申请编号')
      if (decision !== 'approved' && decision !== 'rejected')
        throw invalid('审批结论只能是通过或退回')
      const decideNote = singleLine(note, 'note', LAB_APPLICATION_LIMITS.decideNote)
      const applications = await this.load()
      const index = applications.findIndex((application) => application.id === id)
      if (index < 0) throw new LabApplicationError('这条申请不存在,可能已被删除', 404, 'not_found')
      const current = applications[index]
      if (current.status === decision && current.decideNote === decideNote) return current
      const updated: LabApplication = {
        ...current,
        status: decision,
        decidedAt: (this.deps.now ?? (() => new Date()))().toISOString(),
        decideNote,
      }
      const next = [...applications]
      next[index] = updated
      await this.persist(next)
      this.emit({ reason: 'decided', id })
      return updated
    })
  }

  remove(id: unknown): Promise<void> {
    return this.enqueue(async () => {
      this.requireEnabled()
      if (typeof id !== 'string' || !id) throw invalid('缺少申请编号')
      const applications = await this.load()
      const next = applications.filter((application) => application.id !== id)
      if (next.length === applications.length) {
        throw new LabApplicationError('这条申请不存在,可能已被删除', 404, 'not_found')
      }
      await this.persist(next)
      this.emit({ reason: 'deleted', id })
    })
  }

  private async load(): Promise<LabApplication[]> {
    if (this.cache) return this.cache
    const stored = await readJsonOr<unknown>(this.deps.filePath(), null)
    const applications = normalizeStored(stored)
    applications.sort((a, b) =>
      a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
    )
    this.cache = applications
    return applications
  }

  private async persist(applications: LabApplication[]): Promise<void> {
    const file: StoredFile = { schemaVersion: 1, applications }
    await atomicWrite(this.deps.filePath(), JSON.stringify(file, null, 2))
    this.cache = applications
  }
}

export const labApplicationsService = new LabApplicationsService({
  readCatalog: readCatalogFromLedger,
  filePath: () => path.join(eaaBridge.getDataDir(), 'lab', 'applications.json'),
})

// =============================================================
// 学生 Excel 批量导入 IPC 处理器（M30）
//   - students/parse-excel      解析 + 冲突检测，返回预览
//   - students/import-excel     逐条 add-student + 分班 + 写入学生档案
//   - students/import-template  生成 Excel 模板
// =============================================================

import * as IPC from '@shared/ipc-channels'
import { fieldsToProfilePatch } from '@shared/roster-profile'
import type {
  EAAStudentList,
  StudentImportParams,
  StudentImportPreview,
  StudentImportResult,
  StudentImportTemplateResult,
} from '@shared/types'
import type { IpcMainInvokeEvent } from 'electron'
import { classService } from '../../services/class-service'
import { eaaBridge } from '../../services/eaa-bridge'
import { loadXlsx } from '../../services/files/xlsx-workbook'
import {
  applyStudentRosterProfile,
  isAlreadyExistsError,
  registerRosterPrivacy,
} from '../../services/profile-import'
import { getDownloadService, isDownloadReference } from '../../services/webui/downloads'
import { isOpaqueFileId, resolveUploadedFile } from '../../services/webui/file-plane'
import { atomicWrite } from '../../utils/atomic-write'
import { errText } from '../../utils/err-text'
import { sanitizeClassId, sanitizeName } from '../../utils/sanitize'
import { invalidateStudentsCacheNow } from '../eaa/cache'
import { getWebUploadsDir, handleIpc, isWebUiInvokeEvent } from '../handle'
import {
  buildClassIndex,
  MAX_IMPORT_ROWS,
  parseStudentImportSheets,
  readExcelSheets,
  TEMPLATE_HEADERS,
  TEMPLATE_SHEET_NAME,
  validateExcelFilePath,
} from './excel-import'

/** 获取现有学生名集合（非 Deleted），用于冲突检测 */
async function fetchExistingStudentNames(): Promise<Set<string>> {
  const result = await eaaBridge.execute({ command: 'list-students', args: [] })
  if (!result?.success) {
    throw new Error(`获取现有学生列表失败: ${result?.stderr || '未知错误'}`)
  }
  const students = (result.data as EAAStudentList | null)?.students ?? []
  return new Set(students.filter((s) => s.status !== 'Deleted').map((s) => s.name))
}

function webOwner(event: unknown): string {
  const clientId = (event as { clientId?: unknown } | null)?.clientId
  return typeof clientId === 'string' ? clientId : ''
}

async function resolveExcelInput(
  event: unknown,
  filePath: string,
  extensions: string[],
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  if (isWebUiInvokeEvent(event) && isOpaqueFileId(filePath)) {
    try {
      const file = await resolveUploadedFile(filePath, {
        ownerClientId: webOwner(event),
        uploadsDir: getWebUploadsDir(event),
      })
      return { ok: true, path: file.path }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  const validated = validateExcelFilePath(filePath, extensions)
  if (!validated.ok) return validated
  if (isWebUiInvokeEvent(event)) {
    return { ok: false, error: 'WebUI Excel input requires an opaque fileId' }
  }
  return { ok: true, path: filePath }
}

export function registerStudentExcelHandlers(): void {
  handleIpc(
    IPC.IPC_STUDENTS_PARSE_EXCEL,
    async (e, filePath: string): Promise<StudentImportPreview> => {
      const resolved = await resolveExcelInput(e, filePath, ['.xlsx', '.xls', '.csv'])
      if (!resolved.ok) {
        return { success: false, error: resolved.error, rows: [], errors: [], totalRows: 0 }
      }
      // batch111: 多表合并 — 原 readExcelMatrix 只读首表,寄宿/走读分表
      // 第 2 表起学生全部丢失且无提示(Agent 链路早已用 parseStudentImportSheets)。
      const sheets = readExcelSheets(resolved.path)
      const existingNames = await fetchExistingStudentNames()
      const classIndex = buildClassIndex(classService.list())
      return parseStudentImportSheets(sheets, existingNames, classIndex)
    },
    {
      timer: 'students:parse-excel',
      onError: (msg) => ({ success: false, error: msg, rows: [], errors: [], totalRows: 0 }),
    },
  )

  handleIpc(
    IPC.IPC_STUDENTS_IMPORT_EXCEL,
    async (e: IpcMainInvokeEvent, params: StudentImportParams): Promise<StudentImportResult> => {
      if (!params || typeof params !== 'object' || !Array.isArray(params.rows)) {
        return {
          success: false,
          error: 'params.rows must be an array',
          total: 0,
          imported: 0,
          failed: [],
        }
      }
      if (params.rows.length === 0) {
        return {
          success: false,
          error: 'params.rows must not be empty',
          total: 0,
          imported: 0,
          failed: [],
        }
      }
      // 防呆: 解析端有 5000 行上限,但 import-excel 直收 rows 可被绕过 —
      // 超长 rows 逐条 await 写库长时间阻塞主进程。复用同一上限,超限零写入。
      if (params.rows.length > MAX_IMPORT_ROWS) {
        return {
          success: false,
          error: `数据行数过多: ${params.rows.length}（上限 ${MAX_IMPORT_ROWS} 行）`,
          total: 0,
          imported: 0,
          failed: [],
        }
      }
      const total = params.rows.length
      const failed: StudentImportResult['failed'] = []
      const seen = new Set<string>()
      const privacyItems: Array<{ name: string; patch: ReturnType<typeof fieldsToProfilePatch> }> =
        []
      let imported = 0
      let current = 0
      const sendProgress = (current: number, total: number, imported: number, lastName: string) => {
        try {
          if (!e.sender.isDestroyed()) {
            e.sender.send(IPC.IPC_STUDENTS_IMPORT_PROGRESS, {
              current,
              total,
              imported,
              lastName,
            })
          }
        } catch {
          /* 渲染进程可能已卸载，忽略 */
        }
      }
      sendProgress(0, total, 0, '')
      for (const r of params.rows) {
        const rowNo = Number.isInteger(r?.row) ? r.row : 0
        let ok = false
        let failErr = ''
        let name = ''
        try {
          name = sanitizeName(String(r?.name ?? ''), 'name')
          if (seen.has(name)) {
            failErr = 'duplicate name in import request'
          } else {
            seen.add(name)
            let added = false
            if (!r.alreadyExists) {
              const res = await eaaBridge.execute({ command: 'add-student', args: [name] })
              if (res.success) {
                added = true
              } else if (!isAlreadyExistsError(res.stderr || '', res.data)) {
                failErr = res.stderr || '未知错误'
              }
            }
            if (!failErr) {
              const rawClassId = typeof r?.classId === 'string' ? r.classId : ''
              if (rawClassId) {
                const classId = sanitizeClassId(rawClassId)
                const meta = await eaaBridge.execute({
                  command: 'set-student-meta',
                  args: [name, '--class-id', classId],
                })
                if (!meta.success) {
                  failErr = added
                    ? `class assign failed (new student): ${meta.stderr || '未知错误'}`
                    : `class assign failed (existing student): ${meta.stderr || '未知错误'}`
                }
              }
            }
            if (!failErr) {
              const patch = fieldsToProfilePatch({
                studentId: r.studentId,
                // batch91: 考号此前未转发 → UI 导入链路档案考号永不落盘,
                // 成绩按考号匹配静默失败,隐私引擎漏登考号实体(同 batch48 agent 链路口径)
                examNumber: r.examNumber,
                classId: r.classId,
                idCard: r.idCard,
                gender: r.gender,
                birthDate: r.birthDate,
                phone: r.phone,
                address: r.address,
                email: r.email,
                fatherName: r.fatherName,
                fatherPhone: r.fatherPhone,
                motherName: r.motherName,
                motherPhone: r.motherPhone,
                enrollmentDate: r.enrollmentDate,
                dormNumber: r.dormNumber,
              })
              await applyStudentRosterProfile(name, patch)
              privacyItems.push({ name, patch })
              ok = true
            }
          }
        } catch (err: unknown) {
          failErr = errText(err)
        }
        if (ok) {
          imported += 1
        } else {
          failed.push({ row: rowNo, name, error: failErr })
        }
        current += 1
        sendProgress(current, total, imported, name)
      }
      try {
        await registerRosterPrivacy(privacyItems)
      } catch {
        /* 档案已写入，隐私登记失败不回滚导入 */
      }
      invalidateStudentsCacheNow()
      return { success: true, total, imported, failed }
    },
    {
      timer: 'students:import-excel',
      onError: (msg) => ({ success: false, error: msg, total: 0, imported: 0, failed: [] }),
    },
  )

  handleIpc(
    IPC.IPC_STUDENTS_IMPORT_TEMPLATE,
    async (e, filePath: string): Promise<StudentImportTemplateResult> => {
      if (isWebUiInvokeEvent(e)) {
        const ownerClientId = webOwner(e)
        if (!ownerClientId) return { success: false, error: 'WebUI clientId required' }
        const downloads = getDownloadService()
        const created = isDownloadReference(filePath)
          ? {
              reference: filePath,
              download: undefined,
            }
          : await downloads.create({
              filename: 'students-import-template.xlsx',
              ownerClientId,
            })
        try {
          const destination = downloads.resolveDestination(created.reference, ownerClientId)
          const { utils, write } = loadXlsx()
          const workbook = utils.book_new()
          const worksheet = utils.aoa_to_sheet([[...TEMPLATE_HEADERS]])
          worksheet['!cols'] = TEMPLATE_HEADERS.map((h) => ({ wch: Math.max(12, h.length + 4) }))
          utils.book_append_sheet(workbook, worksheet, TEMPLATE_SHEET_NAME)
          const buf = write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
          await atomicWrite(destination, buf)
          const download = await downloads.finalize(created.reference, ownerClientId)
          return { success: true, filePath: created.reference, download }
        } catch (err) {
          downloads.cancel(created.reference, ownerClientId)
          throw err
        }
      }
      const validated = validateExcelFilePath(filePath, ['.xlsx'])
      if (!validated.ok) {
        return { success: false, error: validated.error }
      }
      const { utils, write } = loadXlsx()
      const workbook = utils.book_new()
      const worksheet = utils.aoa_to_sheet([[...TEMPLATE_HEADERS]])
      worksheet['!cols'] = TEMPLATE_HEADERS.map((h) => ({ wch: Math.max(12, h.length + 4) }))
      utils.book_append_sheet(workbook, worksheet, TEMPLATE_SHEET_NAME)
      // batch185: 原子写 —— XLSX.writeFile 会先截断目标文件,写盘失败(磁盘满/
      // 被占用)时教师原文件被毁、只剩半份 xlsx(打不开也看不出原因)。
      const buf = write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer
      await atomicWrite(filePath, buf)
      return { success: true, filePath }
    },
    {
      timer: 'students:import-template',
      onError: (msg) => ({ success: false, error: msg }),
    },
  )

  console.log(
    '[IPC] Student Excel import handlers registered (parse/import/import-progress/template)',
  )
}

// =============================================================
// grading/paper-intake — 试卷扫描件导入(拷贝进 files/<taskId>/)
//
// 从 grading-service.ts 抽出(batch173)。这是最后一个"文件摄入"巨石,职责单一:
//   批次展开(PDF/zip 每页一批) → 数量/类型/大小校验 → 拷贝落盘 → 登记 → 落库。
// 历史上修过:
//   batch51  同批同名文件净化折叠 → 第二次 copyFile 静默覆盖第一页(串卷);
//   batch106 跨次补录批次序号接续(逻辑名 bN- 不碰撞);
//   batch169 失败路径回收已拷贝文件(否则任务未落库 → 永久孤儿);
//   batch205 存储名按 255 字节封顶(长中文名在 Linux 上 ENAMETOOLONG,整批导入失败)。
// 抽出后依赖注入 getTask/saveTask/withTaskLock/taskFilesDir,可直接用临时目录测
// 边界(数量上限/类型/空批/同名),不必起整个 service。
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import { PAPER_IMAGE_EXTENSIONS } from '@shared/image-formats'
import type { GradingPaper, GradingTask, PaperFile } from '@shared/types'
import { log } from '../../utils/logger'
import { expandImportBatches, unsupportedTypeError, withTempDir } from './archive-import'
import {
  MAX_FILENAME_BYTES,
  mimeFromExt,
  newGradingId,
  safeStoredName,
  utf8ByteLength,
} from './task-guards'

/**
 * 允许的扫描件扩展名。到这一步的已经全是能直接入库的图: pdf / zip / HEIC / TIFF 都在
 * expandImportBatches 里变成了 JPEG 页(手机原图与扫描件的转换也在那一步, ADR 0026)。
 */
const ALLOWED_IMAGE_EXTS = new Set(PAPER_IMAGE_EXTENSIONS.map((ext) => `.${ext}`))
/** 单个文件上限 25MB(扫描件合理上限;超限多半是选错文件) */
const MAX_FILE_BYTES = 25 * 1024 * 1024
/** 单任务试卷份数上限 */
const MAX_PAPERS_PER_TASK = 300
/** 同批撞名时追加的 `-<序号>` 后缀预留的 UTF-8 字节数(序号最多 3 位,留到 7 位) */
const COLLISION_SUFFIX_RESERVE_BYTES = 8

export interface PaperIntakeDeps {
  getTask(taskId: string): Promise<GradingTask>
  saveTask(taskId: string, task: GradingTask): Promise<void>
  withTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T>
  /** 任务扫描件目录(files/<taskId>/) */
  taskFilesDir(taskId: string): string
}

export interface ImportBatch {
  files: Array<{ path: string; name?: string }>
}

export function createPaperIntake(deps: PaperIntakeDeps) {
  return {
    /**
     * 导入试卷扫描件: 拷贝进 files/<taskId>/,每批文件合并为一份试卷。
     * PDF(含 zip 内)经 archive-import 每页一批 —— 多学生合并 PDF 拆成
     * N 份单页卷,同一学生的续页由 identify 管线按卷面身份归组
     * (assignPaper / appendPaperPages)。归组建议由渲染层用
     * matchPaperFilesToStudents 生成,人工确认后经 assignPaper 落库。
     */
    async importPapers(taskId: string, batches: ImportBatch[]): Promise<GradingTask> {
      if (!Array.isArray(batches) || batches.length === 0) {
        throw new Error('导入批次不能为空')
      }
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        // review 态允许补录:批改管线重跑时只批 pending/failed,已批结果不受影响
        if (task.status !== 'draft' && task.status !== 'ready' && task.status !== 'review') {
          throw new Error(`当前状态(${task.status})不可导入试卷(草稿/就绪/待复核可补录)`)
        }
        return withTempDir(async (tmpDir) => {
          // batch106: 跨次补录批次序号接续 — 扫描既有文件逻辑名的 bN- 前缀
          // 取最大值,新导入从 max+1 起,页键不与首次导入碰撞(串卷根治)。
          let maxBatchSeq = 0
          for (const p of task.papers) {
            for (const f of p.files) {
              const m = f.name.match(/^b(\d+)-/)
              if (m) maxBatchSeq = Math.max(maxBatchSeq, Number(m[1]))
            }
          }
          const expanded = await expandImportBatches(batches, tmpDir, maxBatchSeq)
          if (task.papers.length + expanded.length > MAX_PAPERS_PER_TASK) {
            throw new Error(`超出单任务试卷上限 ${MAX_PAPERS_PER_TASK}`)
          }
          const destDir = deps.taskFilesDir(taskId)
          await fsp.mkdir(destDir, { recursive: true })
          const now = new Date().toISOString()
          // batch169: 记录已拷贝的物理文件 —— 中途任一文件校验失败时整个导入抛错,
          // 任务 JSON 不会落库(内存改动作废),这些文件就成了永久孤儿(重试生成新
          // paper id/新文件名,再也对不上)。失败路径尽力回收。
          const copiedFiles: string[] = []
          try {
            for (const batch of expanded) {
              if (!Array.isArray(batch?.files) || batch.files.length === 0) {
                throw new Error('每批必须包含至少一个文件')
              }
              const paper: GradingPaper = {
                id: newGradingId('paper'),
                studentName: null,
                files: [],
                uploadedAt: now,
                status: 'unassigned',
              }
              for (const f of batch.files) {
                if (typeof f?.path !== 'string' || f.path.length === 0) {
                  throw new Error('文件路径不能为空')
                }
                const ext = path.extname(f.path).toLowerCase()
                if (!ALLOWED_IMAGE_EXTS.has(ext)) throw unsupportedTypeError(f.path)
                const stat = await fsp.stat(f.path)
                if (!stat.isFile()) throw new Error(`不是文件: ${f.path}`)
                if (stat.size > MAX_FILE_BYTES) {
                  throw new Error(
                    `文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限: ${path.basename(f.path)}`,
                  )
                }
                const original = f.name?.trim() || path.basename(f.path)
                // batch205: 整个文件名分量不超过 255 字节(Linux 的硬上限;Windows 数 UTF-16 单元
                // 更宽)。前缀 `${paper.id}-` 与下面的撞名后缀 `-<序号>` 不在 safeStoredName
                // 的预算里,先扣掉再传——此前净化名按 120 单元尾截,120 个汉字是 360 字节。
                const prefix = `${paper.id}-`
                const nameBytes =
                  MAX_FILENAME_BYTES - utf8ByteLength(prefix) - COLLISION_SUFFIX_RESERVE_BYTES
                let storedName = `${prefix}${safeStoredName(original, { maxBytes: nameBytes })}`
                // batch51: 净化折叠空白/截断尾部可致同批同名 — 第二次 copyFile
                // 会静默覆盖第一页(两条记录指向同一物理文件)。碰撞加序号后缀。
                if (paper.files.some((pf) => pf.storedName === storedName)) {
                  const nameExt = path.extname(storedName)
                  const stem = storedName.slice(0, storedName.length - nameExt.length)
                  let n = 2
                  while (paper.files.some((pf) => pf.storedName === `${stem}-${n}${nameExt}`)) n++
                  storedName = `${stem}-${n}${nameExt}`
                }
                const destPath = path.join(destDir, storedName)
                await fsp.copyFile(f.path, destPath)
                copiedFiles.push(destPath)
                const record: PaperFile = {
                  name: original,
                  storedName,
                  mime: mimeFromExt(ext),
                  bytes: stat.size,
                }
                paper.files.push(record)
              }
              if (paper.files.length === 0) throw new Error('每批至少一个文件')
              task.papers.push(paper)
            }
            task.updatedAt = now
            await deps.saveTask(taskId, task)
            log('info', 'grading', `papers imported: ${expanded.length} batches → ${task.id}`)
            return task
          } catch (err) {
            // batch169: 失败路径回收本次已拷贝的文件(尽力而为,失败不掩盖原错误)
            await Promise.all(
              copiedFiles.map(async (p) => {
                try {
                  await fsp.unlink(p)
                } catch {
                  /* ignore */
                }
              }),
            )
            throw err
          }
        })
      })
    },
  }
}

export type PaperIntake = ReturnType<typeof createPaperIntake>

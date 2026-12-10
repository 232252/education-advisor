// =============================================================
// Host print/export tasks. The renderer supplies task-scoped options only;
// this service loads task files and serializes a trusted print document.
// =============================================================

import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { GradingDownloadTask, GradingPrintOptions } from '@shared/api/grading'
import {
  type PaperSpec,
  paperSpecById,
  paperSpecToPdfPageSize,
  paperSpecToPrintPageSize,
} from '@shared/grading-geometry'
import {
  effectiveTotalScore,
  isHomeworkTask,
  type PaperMarkOverlay,
  paperMarkOverlays,
  paperMarkScoreRows,
  rubricFullMark,
} from '@shared/grading-helpers'
import {
  DEFAULT_OVERLAY_CALIBRATION,
  layoutOverlayPaper,
  type OverlayCalibration,
} from '@shared/overlay-layout'
import type { GradingPaper, GradingTask, PrintOrder } from '@shared/types'
import { BrowserWindow, nativeImage } from 'electron'
import { gradingService } from './grading/grading-service'
import { buildSummaryCsv } from './grading/summary-export'
import {
  buildPrintDocumentHtml,
  type PrintDocumentModel,
  type PrintElement,
  type PrintPageModel,
  type PrintTextElement,
} from './print-document'

const PRINT_TIMEOUT_MS = 30_000
const DOWNLOAD_TTL_MS = 5 * 60_000

export interface PrintResult {
  ok: boolean
  reason?: string
}

interface DownloadEntry {
  id: string
  ownerClientId: string
  filePath: string
  fileName: string
  mimeType: string
  bytes: number
  expiresAt: number
  consumed: boolean
  timer: NodeJS.Timeout
}

export interface ConsumedDownload {
  filePath: string
  fileName: string
  mimeType: string
  bytes: number
}

export interface PrintServiceOptions {
  createWindow?: () => BrowserWindow
  tempRoot?: string
  now?: () => number
  downloadTtlMs?: number
}

interface TaskImage {
  dataUrl: string
  width: number
  height: number
}

/** 文件名里的非法字符换成下划线、去掉结尾的点与空格,空了用 fallback。页面导出与对话工具导出共用。 */
export function safeFileName(name: string, fallback: string, ext: string): string {
  const cleaned = name
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional filename guard
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
  const stem = cleaned.toLowerCase().endsWith(ext) ? cleaned.slice(0, -ext.length) : cleaned
  return `${stem || fallback}${ext}`
}

function text(
  value: string,
  xMm: number,
  yMm: number,
  widthMm: number,
  fontSizePt: number,
  extra: Partial<PrintTextElement> = {},
): PrintTextElement {
  return { kind: 'text', text: value, xMm, yMm, widthMm, fontSizePt, ...extra }
}

function approximateLines(value: string, widthMm: number, fontSizePt: number): number {
  if (!value) return 1
  const charsPerLine = Math.max(1, Math.floor(widthMm / (fontSizePt * 0.3528)))
  return value
    .split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
}

function overlayPage(
  spec: PaperSpec,
  layout: ReturnType<typeof layoutOverlayPaper>,
  pageIndex: number,
): PrintPageModel {
  const page = layout.pages[pageIndex]
  const elements: PrintElement[] = []
  if (layout.total && pageIndex === 0) {
    const total = layout.total
    elements.push(
      text(total.mainText, total.xMm, total.yMm, spec.widthMm - total.xMm - 6, total.mainPt, {
        color: '#b91c1c',
        bold: true,
        lineHeight: 1,
        whiteSpace: 'nowrap',
      }),
      text(total.subText, total.xMm, total.yMm + total.mainPt * 0.3528, 40, total.subPt, {
        color: '#b91c1c',
        lineHeight: 1,
        whiteSpace: 'nowrap',
      }),
    )
  }
  for (const mark of page?.marks ?? []) {
    elements.push(
      text(mark.text, mark.xMm, mark.yMm, spec.widthMm - mark.xMm - 6, mark.pt, {
        color: '#b91c1c',
        bold: true,
        lineHeight: 1,
        whiteSpace: 'nowrap',
      }),
    )
  }
  for (const note of page?.notes ?? []) {
    elements.push(
      text([note.header, ...note.lines].join('\n'), note.xMm, note.yMm, note.widthMm, note.pt, {
        color: '#991b1b',
        lineHeight: note.lineHeightMm / (note.pt * 0.3528),
      }),
    )
  }
  return { widthMm: spec.widthMm, heightMm: spec.heightMm, elements }
}

function fittedImage(
  image: TaskImage,
  maxWidthMm: number,
  maxHeightMm: number,
): { widthMm: number; heightMm: number } {
  const width = image.width > 0 ? image.width : maxWidthMm
  const height = image.height > 0 ? image.height : maxHeightMm
  const scale = Math.min(maxWidthMm / width, maxHeightMm / height)
  return { widthMm: width * scale, heightMm: height * scale }
}

function marksOnImage(
  overlays: PaperMarkOverlay[],
  pageIndex: number,
  xMm: number,
  yMm: number,
  widthMm: number,
  heightMm: number,
): PrintElement[] {
  const elements: PrintElement[] = []
  const marks = overlays.filter((overlay) => overlay.page === pageIndex)
  for (const mark of marks) {
    const left = mark.x + mark.w <= 0.9 ? mark.x + mark.w : mark.x
    const translate = mark.x + mark.w <= 0.9 ? 0.4 : -2.2
    elements.push(
      text(
        mark.mark,
        xMm + left * widthMm + translate,
        yMm + mark.y * heightMm - 1.8,
        24,
        mark.verdict === 'partial' ? 8 : 9.5,
        {
          color: '#b91c1c',
          bold: true,
          lineHeight: 1,
          whiteSpace: 'nowrap',
        },
      ),
    )
  }
  const desired = marks
    .filter((mark) => mark.note.length > 0)
    .map((mark) => ({ mark, at: Math.min(Math.max((mark.y + mark.h / 2) * 100, 2), 96) }))
    .sort((a, b) => a.at - b.at)
  let previousBottom = 0
  for (const { mark, at } of desired) {
    const slot = Math.min(6 + Math.ceil(mark.note.length / 40) * 5, 22)
    const top = Math.min(Math.max(at - slot / 2, previousBottom), 100 - slot)
    previousBottom = top + slot
    elements.push(
      text(mark.note, xMm + widthMm + 2, yMm + (top / 100) * heightMm, 24, 7, {
        color: '#991b1b',
        lineHeight: 1.35,
      }),
    )
  }
  return elements
}

export class PrintService {
  private readonly downloads = new Map<string, DownloadEntry>()
  private readonly activeTasks = new Set<Promise<unknown>>()
  private readonly options: Required<
    Pick<PrintServiceOptions, 'tempRoot' | 'now' | 'downloadTtlMs'>
  >
  private readonly createWindow: () => BrowserWindow

  constructor(options: PrintServiceOptions = {}) {
    this.options = {
      tempRoot: options.tempRoot ?? os.tmpdir(),
      now: options.now ?? Date.now,
      downloadTtlMs: options.downloadTtlMs ?? DOWNLOAD_TTL_MS,
    }
    this.createWindow =
      options.createWindow ??
      (() =>
        new BrowserWindow({
          show: false,
          skipTaskbar: true,
          webPreferences: {
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            javascript: false,
            webSecurity: true,
          },
        }))
  }

  private trackTask<T>(task: Promise<T>): Promise<T> {
    this.activeTasks.add(task)
    void task.finally(() => this.activeTasks.delete(task)).catch(() => {})
    return task
  }

  private assertOptions(taskId: string, options: GradingPrintOptions): void {
    if (!taskId) throw new Error('taskId 不能为空')
    if (
      options.order !== undefined &&
      !['name-asc', 'name-desc', 'upload-asc'].includes(options.order)
    ) {
      throw new Error('非法 order(合法值 name-asc|name-desc|upload-asc)')
    }
    if (
      options.duplexMode !== undefined &&
      !['simplex', 'shortEdge', 'longEdge'].includes(options.duplexMode)
    ) {
      throw new Error('非法 duplexMode(合法值 simplex|shortEdge|longEdge)')
    }
    if (
      options.paperIds !== undefined &&
      (!Array.isArray(options.paperIds) ||
        options.paperIds.length === 0 ||
        options.paperIds.length > 300 ||
        options.paperIds.some((id) => typeof id !== 'string' || id.length === 0))
    ) {
      throw new Error('paperIds 必须是 1~300 个非空字符串')
    }
  }

  private async taskImages(task: GradingTask, papers: GradingPaper[]): Promise<TaskImage[][]> {
    return Promise.all(
      papers.map(async (paper) =>
        Promise.all(
          paper.files.map(async (file) => {
            const data = await gradingService.readPaperFile(task.id, file.storedName)
            const image = nativeImage.createFromBuffer(Buffer.from(data.base64, 'base64'))
            const size = image.getSize()
            return {
              dataUrl: `data:${data.mime};base64,${data.base64}`,
              width: size.width,
              height: size.height,
            }
          }),
        ),
      ),
    )
  }

  private async documentFor(
    task: GradingTask,
    options: GradingPrintOptions,
    forcedMode?: 'overlay' | 'paper' | 'report',
  ): Promise<{ model: PrintDocumentModel; spec: PaperSpec }> {
    this.assertOptions(task.id, options)
    const spec = paperSpecById(options.paperSpecId)
    const mode = forcedMode ?? options.mode ?? 'paper'
    const papers = task.papers.filter((paper) => paper.ai)
    const selected = options.paperIds
      ? papers.filter((paper) => options.paperIds?.includes(paper.id))
      : papers
    if (selected.length === 0) throw new Error('没有已批改的试卷可打印')
    if (options.paperIds && selected.length !== new Set(options.paperIds).size) {
      throw new Error('paperIds 含未知试卷或未批改试卷')
    }
    const order: PrintOrder = options.order ?? 'name-asc'
    selected.sort((a, b) => {
      if (order === 'upload-asc') return a.uploadedAt.localeCompare(b.uploadedAt)
      const an = a.studentName ?? '\uffff'
      const bn = b.studentName ?? '\uffff'
      const compared = an.localeCompare(bn, 'zh-CN')
      return order === 'name-desc' ? -compared : compared
    })
    const images = await this.taskImages(task, selected)
    const pages: PrintPageModel[] = []

    if (mode === 'overlay') {
      const calibration: OverlayCalibration =
        task.overlayPrint?.calibration ?? DEFAULT_OVERLAY_CALIBRATION
      for (const [index, paper] of selected.entries()) {
        const quads = paper.overlayQuads ?? []
        const imageSizes = images[index].map((image) => ({
          width: image.width,
          height: image.height,
        }))
        const layout = layoutOverlayPaper({
          paper,
          rubric: task.rubric,
          quads,
          imageSizes,
          spec,
          calibration,
          template: task.overlayTemplate,
        })
        const pageCount = Math.max(images[index].length, layout.pages.length)
        for (let page = 0; page < pageCount; page++) pages.push(overlayPage(spec, layout, page))
      }
    } else {
      const fullMark = rubricFullMark(task.rubric)
      for (const [index, paper] of selected.entries()) {
        const overlays = paperMarkOverlays(paper, task.rubric)
        const total = effectiveTotalScore(paper)
        const student = paper.studentName ?? '未归组'
        if (mode === 'report') {
          const rows = paperMarkScoreRows(paper, task.rubric)
          const chunks: (typeof rows)[] = []
          for (let i = 0; i < rows.length; i += 12) chunks.push(rows.slice(i, i + 12))
          if (chunks.length === 0) chunks.push([])
          for (const [chunkIndex, chunk] of chunks.entries()) {
            const elements: PrintElement[] = [
              text(`批阅痕迹 — ${task.name}`, 12, 12, 150, 17, { bold: true }),
              text(
                `学生: ${student}${task.className ? ` · ${task.className}` : ''}`,
                12,
                24,
                150,
                9,
                { color: '#4b5563' },
              ),
              text(`${total ?? '—'}/${fullMark}`, 165, 12, 33, 16, { bold: true }),
              { kind: 'rule', xMm: 12, yMm: 34, widthMm: 186, thicknessMm: 0.5 },
            ]
            let y = chunkIndex === 0 ? 40 : 16
            if (chunkIndex === 0) {
              elements.push(
                text('✓ 全对 · ✗ 零分 · 数字为该题得分；红字为扣分说明', 12, y, 186, 8, {
                  color: '#b91c1c',
                }),
              )
              y += 7
            }
            elements.push(
              text('题号', 12, y, 82, 8, { bold: true }),
              text('满分', 96, y, 18, 8, { bold: true }),
              text('得分', 116, y, 18, 8, { bold: true }),
              text('评语', 136, y, 62, 8, { bold: true }),
              {
                kind: 'rule',
                xMm: 12,
                yMm: y + 5,
                widthMm: 186,
                thicknessMm: 0.2,
                color: '#6b7280',
              },
            )
            y += 7
            for (const [rowIndex, row] of chunk.entries()) {
              const comment = [
                row.comment || row.evidence || '—',
                row.deductionNotes.length ? `扣分: ${row.deductionNotes.join(' · ')}` : '',
                row.markNotes.join(' · '),
              ]
                .filter(Boolean)
                .join('\n')
              const rowHeight = Math.max(
                8,
                approximateLines(`${rowIndex + 1}. ${row.title}`, 80, 8) * 3.6,
                approximateLines(comment, 60, 8) * 3.6,
              )
              elements.push(
                text(`${rowIndex + 1 + chunkIndex * 12}. ${row.title}`, 12, y, 82, 8),
                text(String(row.fullMark), 96, y, 18, 8),
                text(row.score == null ? '—' : String(row.score), 116, y, 18, 8),
                text(comment, 136, y, 62, 8, {
                  color: row.deductionNotes.length ? '#b91c1c' : '#111827',
                }),
                {
                  kind: 'rule',
                  xMm: 12,
                  yMm: y + rowHeight,
                  widthMm: 186,
                  thicknessMm: 0.15,
                  color: '#d1d5db',
                },
              )
              y += rowHeight + 1
            }
            if (chunkIndex === 0 && paper.review?.overallComment) {
              elements.push(text(`总评：${paper.review.overallComment}`, 12, y + 3, 186, 8))
            }
            pages.push({ widthMm: spec.widthMm, heightMm: spec.heightMm, elements })
          }
        }
        for (const [pageIndex, image] of images[index].entries()) {
          const fitted = fittedImage(image, spec.widthMm - 40, spec.heightMm - 32)
          const xMm = 8
          const yMm = mode === 'report' ? 18 : 8
          const elements: PrintElement[] = [
            { kind: 'image', dataUrl: image.dataUrl, xMm, yMm, ...fitted },
            ...marksOnImage(overlays, pageIndex, xMm, yMm, fitted.widthMm, fitted.heightMm),
          ]
          if (mode === 'paper') {
            elements.push(
              text(
                `${student} · ${total ?? '—'}/${fullMark} · 第 ${pageIndex + 1} 页`,
                8,
                spec.heightMm - 9,
                spec.widthMm - 16,
                6,
                { color: '#6b7280' },
              ),
            )
          } else {
            elements.push(
              text(`${student} · 卷面批注 · 第 ${pageIndex + 1} 页`, 8, 10, spec.widthMm - 16, 7, {
                color: '#4b5563',
              }),
            )
          }
          pages.push({ widthMm: spec.widthMm, heightMm: spec.heightMm, elements })
        }
      }
    }
    if (pages.length === 0) throw new Error('试卷没有可打印的扫描件')
    return { model: { title: `${task.name} - 批阅痕迹`, pages }, spec }
  }

  private async withTaskWindow<T>(
    model: PrintDocumentModel,
    run: (window: BrowserWindow) => Promise<T>,
  ): Promise<T> {
    const dir = await fsp.mkdtemp(path.join(this.options.tempRoot, 'ea-print-'))
    const htmlPath = path.join(dir, 'document.html')
    let window: BrowserWindow | null = null
    let timer: NodeJS.Timeout | undefined
    try {
      await fsp.writeFile(htmlPath, buildPrintDocumentHtml(model), {
        encoding: 'utf8',
        mode: 0o600,
      })
      window = this.createWindow()
      const taskWindow = window
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('打印任务加载超时')), PRINT_TIMEOUT_MS)
        const cleanup = () => {
          if (timer) clearTimeout(timer)
          taskWindow.webContents.off('did-finish-load', onLoad)
          taskWindow.webContents.off('did-fail-load', onFail)
        }
        const onLoad = () => {
          cleanup()
          resolve()
        }
        const onFail = (_event: unknown, code: number, description: string) => {
          cleanup()
          reject(new Error(`打印文档加载失败(${code}): ${description}`))
        }
        taskWindow.webContents.on('did-finish-load', onLoad)
        taskWindow.webContents.on('did-fail-load', onFail)
        void taskWindow.loadFile(htmlPath).catch((error: unknown) => {
          cleanup()
          reject(error)
        })
      })
      // did-finish-load fires after the document load event, including data-URL
      // raster images. The task window has JavaScript disabled; no script runs.
      return await run(taskWindow)
    } finally {
      if (timer) clearTimeout(timer)
      if (window && !window.isDestroyed()) window.destroy()
      await fsp.rm(dir, { recursive: true, force: true })
    }
  }

  async printOverlay(taskId: string, options: GradingPrintOptions): Promise<PrintResult> {
    const task = await gradingService.getTask(taskId)
    const { model, spec } = await this.documentFor(task, options, 'overlay')
    const pageSize = paperSpecToPrintPageSize(spec)
    return this.trackTask(
      this.withTaskWindow(
        model,
        (window) =>
          new Promise<PrintResult>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('打印任务超时')), PRINT_TIMEOUT_MS)
            window.webContents.print(
              {
                silent: true,
                deviceName: options.deviceName,
                pageSize,
                margins: { marginType: 'none' },
                printBackground: true,
                ...(options.duplexMode ? { duplexMode: options.duplexMode } : {}),
              },
              (ok, reason) => {
                clearTimeout(timer)
                resolve({ ok, reason })
              },
            )
          }),
      ),
    )
  }

  private async createDownload(
    filePath: string,
    fileName: string,
    mimeType: string,
    ownerClientId: string,
  ): Promise<GradingDownloadTask> {
    const stat = await fsp.stat(filePath)
    const id = randomUUID()
    const expiresAt = this.options.now() + this.options.downloadTtlMs
    const timer = setTimeout(() => void this.removeDownload(id), this.options.downloadTtlMs)
    timer.unref?.()
    this.downloads.set(id, {
      id,
      ownerClientId,
      filePath,
      fileName,
      mimeType,
      bytes: stat.size,
      expiresAt,
      consumed: false,
      timer,
    })
    return {
      downloadId: id,
      fileName,
      mimeType,
      bytes: stat.size,
      expiresAt: new Date(expiresAt).toISOString(),
      url: `/downloads/${id}`,
    }
  }

  async exportSummaryCsv(
    taskId: string,
    fileName?: string,
    ownerClientId = 'local',
    rosterNames: string[] = [],
  ): Promise<GradingDownloadTask> {
    const task = await gradingService.getTask(taskId)
    const dir = await fsp.mkdtemp(path.join(this.options.tempRoot, 'ea-download-'))
    const name = safeFileName(
      fileName || `${task.name}-${isHomeworkTask(task) ? '作业汇总' : '成绩汇总'}`,
      '成绩汇总',
      '.csv',
    )
    const filePath = path.join(dir, name)
    try {
      const csv = buildSummaryCsv(task, { rosterNames })
      await fsp.writeFile(filePath, csv, { encoding: 'utf8', mode: 0o600 })
      return await this.createDownload(filePath, name, 'text/csv; charset=utf-8', ownerClientId)
    } catch (error) {
      await fsp.rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  /**
   * 批阅痕迹 PDF 的内容(不落盘)。页面导出走受控下载,对话工具把它写进会话产出目录——
   * 渲染是同一份(ADR 0023)。
   */
  async renderAnnotatedPdf(taskId: string, options: GradingPrintOptions): Promise<Uint8Array> {
    const task = await gradingService.getTask(taskId)
    const { model, spec } = await this.documentFor(task, options)
    return this.trackTask(
      this.withTaskWindow(model, (window) =>
        window.webContents.printToPDF({
          printBackground: true,
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          pageSize: paperSpecToPdfPageSize(spec),
          ...(options.duplexMode ? { duplexMode: options.duplexMode } : {}),
        }),
      ),
    )
  }

  async exportPdf(
    taskId: string,
    options: GradingPrintOptions,
    ownerClientId = 'local',
  ): Promise<GradingDownloadTask> {
    const task = await gradingService.getTask(taskId)
    const pdf = await this.renderAnnotatedPdf(taskId, options)
    const dir = await fsp.mkdtemp(path.join(this.options.tempRoot, 'ea-download-'))
    const name = safeFileName(options.fileName || `${task.name}-批阅痕迹`, '批阅痕迹', '.pdf')
    const filePath = path.join(dir, name)
    try {
      await fsp.writeFile(filePath, pdf, { mode: 0o600 })
      return await this.createDownload(filePath, name, 'application/pdf', ownerClientId)
    } catch (error) {
      await fsp.rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  /** Gateway-only: consume the opaque one-time ticket, never expose filePath via IPC. */
  consumeDownload(downloadId: string, ownerClientId?: string): ConsumedDownload {
    const entry = this.downloads.get(downloadId)
    if (!entry || entry.consumed || entry.expiresAt <= this.options.now()) {
      throw new Error('下载任务不存在或已过期')
    }
    if (ownerClientId && entry.ownerClientId !== ownerClientId) {
      throw new Error('下载任务访问被拒绝')
    }
    entry.consumed = true
    return {
      filePath: entry.filePath,
      fileName: entry.fileName,
      mimeType: entry.mimeType,
      bytes: entry.bytes,
    }
  }

  /** Gateway calls after streaming (or on aborted download). Idempotent. */
  async releaseDownload(downloadId: string): Promise<void> {
    await this.removeDownload(downloadId)
  }

  private async removeDownload(downloadId: string): Promise<void> {
    const entry = this.downloads.get(downloadId)
    if (!entry) return
    this.downloads.delete(downloadId)
    clearTimeout(entry.timer)
    await fsp.rm(path.dirname(entry.filePath), { recursive: true, force: true })
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([...this.activeTasks])
    await Promise.all([...this.downloads.keys()].map((id) => this.removeDownload(id)))
  }
}

export const printService = new PrintService()

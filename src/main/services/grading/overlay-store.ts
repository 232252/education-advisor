// =============================================================
// grading/overlay-store — 套打(overlay)相关的任务字段落库
//
// 从 grading-service.ts 抽出(batch161)。抽出理由:
//   1. 这三块(saveQuads / savePrintSettings / saveTemplate)只做「校验 + 改任务
//      字段 + 落盘」,与任务状态机、发布、导入等职责无关,却和它们挤在同一个
//      1000+ 行类里;想验证四点归一/校准钳制/母版逐题框校验都得起整套存储;
//   2. 依赖面很窄(getTask / saveTask / withTaskLock),用注入即可在内存里测;
//   3. 套打是打印件正确性的关键路径(坐标归一/页数对齐/题号对齐),历史上
//      batch73/103/106/116/142 多次修这里 —— 聚成一个模块,后续改动有明确归属。
//
// 行为零变化:校验顺序、错误文案、锁粒度全部沿用原实现(含历史 batch 注释)。
// =============================================================

import { PAPER_SPECS, type PageQuad, quadIsUsable } from '@shared/grading-geometry'
import type {
  GradeAnnotationBox,
  GradingTask,
  OverlayPrintSettings,
  PaperFile,
} from '@shared/types'
import { isRecordLike } from './task-guards'

export interface OverlayStoreDeps {
  /** 读任务(会做历史结构归一) */
  getTask(taskId: string): Promise<GradingTask>
  /** 任务整体落盘(原子写) */
  saveTask(taskId: string, task: GradingTask): Promise<void>
  /** 按任务串行化(与任务其它写路径共用同一把锁) */
  withTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T>
}

/** 四点归一(源:自动检测/人工);非法返回 null —— 人工点不再过几何可用性 */
export function sanitizeQuad(v: unknown): PageQuad | null {
  if (v === null) return null
  if (!isRecordLike(v)) return null
  const source = v.source
  if (source !== 'corner' && source !== 'anchors' && source !== 'ai' && source !== 'manual') {
    return null
  }
  const pt = (p: unknown): { x: number; y: number } | null => {
    if (!isRecordLike(p)) return null
    const x = Number(p.x)
    const y = Number(p.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    return { x, y }
  }
  const tl = pt(v.tl)
  const tr = pt(v.tr)
  const br = pt(v.br)
  const bl = pt(v.bl)
  const imageWidth = Number(v.imageWidth)
  const imageHeight = Number(v.imageHeight)
  const confidence = Number(v.confidence)
  if (!tl || !tr || !br || !bl) return null
  if (!Number.isFinite(imageWidth) || imageWidth <= 0) return null
  if (!Number.isFinite(imageHeight) || imageHeight <= 0) return null
  const quad: PageQuad = {
    tl,
    tr,
    br,
    bl,
    source,
    confidence: Number.isFinite(confidence) ? Math.min(Math.max(confidence, 0), 1) : 0.5,
    imageWidth,
    imageHeight,
    ...(typeof v.detectedAt === 'string' && v.detectedAt.length > 0
      ? { detectedAt: v.detectedAt }
      : {}),
  }
  // 人工四点是最终真相,不再过几何可用性检查
  if (source !== 'manual' && !quadIsUsable(quad)) return null
  return quad
}

/** 校准值归一:接受有限 number 或纯数字字符串(网关 JSON 可达);非法返回 NaN */
function toFiniteCalibration(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && /^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(v.trim())) {
    return Number(v.trim())
  }
  return Number.NaN
}

export interface OverlayTemplateInput {
  files: PaperFile[]
  quads?: Array<PageQuad | null>
  boxes?: Record<string, GradeAnnotationBox>
  calibratedAt?: string
}

export function createOverlayStore(deps: OverlayStoreDeps) {
  function findPaper(task: GradingTask, paperId: string) {
    const paper = task.papers.find((p) => p.id === paperId)
    if (!paper) throw new Error(`试卷不存在: ${paperId}`)
    return paper
  }

  return {
    /**
     * 套打定位四点落库(页下标对齐;自动检测/人工四点共用)。
     * 单页不可用存 null(渲染层显示失败列表);整份无文件抛错。
     */
    async saveQuads(
      taskId: string,
      paperId: string,
      quads: Array<PageQuad | null>,
    ): Promise<GradingTask> {
      if (!Array.isArray(quads) || quads.length === 0) throw new Error('quads 必须是非空数组')
      if (quads.length > 20) throw new Error('单份试卷页数异常(>20)')
      const cleaned = quads.map((q) => sanitizeQuad(q))
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        const paper = findPaper(task, paperId)
        if (paper.files.length === 0) throw new Error('该试卷没有扫描件')
        // batch106: 长度必须与页数一致 — 3 页卷存 1 个 quad 时对齐状态
        // .some(q==null) 为 false 误判"已对齐",缺页无四角仍套打红痕错位。
        if (cleaned.length !== paper.files.length) {
          throw new Error(`四角数量(${cleaned.length})与试卷页数(${paper.files.length})不一致`)
        }
        paper.overlayQuads = cleaned
        task.updatedAt = new Date().toISOString()
        await deps.saveTask(taskId, task)
        return task
      })
    },

    /** 套打设置落库(纸张规格 + 试打校准);打印属读侧操作,不限任务状态 */
    async savePrintSettings(taskId: string, patch: OverlayPrintSettings): Promise<GradingTask> {
      if (patch.paperSpecId !== undefined) {
        if (!PAPER_SPECS.some((s) => s.id === patch.paperSpecId)) {
          throw new Error(`非法纸张规格: ${String(patch.paperSpecId)}`)
        }
      }
      if (patch.deviceName !== undefined) {
        if (typeof patch.deviceName !== 'string' || patch.deviceName.length > 200) {
          throw new Error('deviceName 必须是 ≤200 字符的字符串')
        }
      }
      // batch103: 校准值归一化为 number 落库 — 原 Number() 校验通过后原样
      // 存原值: 字符串数字落库后 overlay-layout `x*scale+dx` 变字符串拼接
      // 坐标污染,.toFixed 崩打印页。空串/非数字文本拒绝(Number('')=0 同型防呆)。
      let nextCalibration: OverlayPrintSettings['calibration']
      if (patch.calibration !== undefined) {
        const c = patch.calibration
        if (!isRecordLike(c)) throw new Error('calibration 必须是对象')
        const scale = toFiniteCalibration(c.scalePct)
        const dx = toFiniteCalibration(c.dxMm)
        const dy = toFiniteCalibration(c.dyMm)
        if (!Number.isFinite(scale) || scale < 90 || scale > 110) {
          throw new Error('scalePct 必须在 90–110 之间')
        }
        if (!Number.isFinite(dx) || Math.abs(dx) > 30) throw new Error('dxMm 必须在 ±30mm 内')
        if (!Number.isFinite(dy) || Math.abs(dy) > 30) throw new Error('dyMm 必须在 ±30mm 内')
        nextCalibration = { scalePct: scale, dxMm: dx, dyMm: dy }
      }
      const nextSpecId = patch.paperSpecId
      const nextDevice = patch.deviceName
      return deps.withTaskLock(taskId, async () => {
        const task = await deps.getTask(taskId)
        const current: OverlayPrintSettings = { ...(task.overlayPrint ?? {}) }
        if (nextSpecId !== undefined) current.paperSpecId = nextSpecId
        if (nextCalibration !== undefined) current.calibration = nextCalibration
        if (nextDevice !== undefined) current.deviceName = nextDevice
        task.overlayPrint = current
        task.updatedAt = new Date().toISOString()
        await deps.saveTask(taskId, task)
        return task
      })
    },

    /**
     * 母版标定落库: 文件档案 + 每页四点 + 逐题作答区。
     * 深校验(quads 走 sanitizeQuad;boxes 坐标钳制 0-1 且题号须在量规内)。
     * opts.skipLock: 调用方已持任务锁(如母版标定全程)时传 true,避免非重入队列死锁。
     */
    async saveTemplate(
      taskId: string,
      template: OverlayTemplateInput,
      opts?: { skipLock?: boolean },
    ): Promise<GradingTask> {
      if (!Array.isArray(template.files) || template.files.length === 0) {
        throw new Error('template.files 必须是非空数组')
      }
      if (template.files.length > 20) throw new Error('样卷页数异常(>20)')
      for (const f of template.files) {
        if (
          !isRecordLike(f) ||
          typeof f.name !== 'string' ||
          typeof f.storedName !== 'string' ||
          typeof f.mime !== 'string' ||
          !Number.isFinite(Number(f.bytes))
        ) {
          throw new Error('template.files 每项需含 name/storedName/mime/bytes')
        }
        if (
          f.storedName.includes('/') ||
          f.storedName.includes('\\') ||
          f.storedName.includes('..')
        ) {
          throw new Error('非法样卷存储名')
        }
      }
      const quads = Array.isArray(template.quads)
        ? template.quads.map((q) => sanitizeQuad(q))
        : undefined
      let boxes: Record<string, GradeAnnotationBox> | undefined
      if (template.boxes && typeof template.boxes === 'object') {
        const task = await deps.getTask(taskId)
        const known = new Set(task.rubric.map((q) => q.id))
        const clean: Record<string, GradeAnnotationBox> = {}
        for (const [qid, box] of Object.entries(template.boxes)) {
          if (!known.has(qid) || !isRecordLike(box)) continue
          const x = Number(box.x)
          const y = Number(box.y)
          const w = Number(box.w)
          const h = Number(box.h)
          const page = Number(box.page)
          if (![x, y, w, h].every(Number.isFinite)) continue
          clean[qid] = {
            page: Number.isInteger(page) && page >= 0 ? page : 0,
            x: Math.min(Math.max(x, 0), 1),
            y: Math.min(Math.max(y, 0), 1),
            w: Math.min(Math.max(w, 0.02), 1),
            h: Math.min(Math.max(h, 0.02), 1),
          }
        }
        boxes = clean
      }
      const writeTemplate = async (): Promise<GradingTask> => {
        const task = await deps.getTask(taskId)
        // batch161: calibratedAt 先 trim 再判空 —— 原只看 length>0,纯空白
        // ('   ')会被当成"已标定"落库,渲染层据它显示已校准状态、跳过标定入口。
        const calibratedAt = template.calibratedAt?.trim()
        task.overlayTemplate = {
          files: template.files,
          ...(quads ? { quads } : {}),
          ...(boxes ? { boxes } : {}),
          ...(calibratedAt ? { calibratedAt } : {}),
        }
        task.updatedAt = new Date().toISOString()
        await deps.saveTask(taskId, task)
        return task
      }
      return opts?.skipLock ? writeTemplate() : deps.withTaskLock(taskId, writeTemplate)
    },
  }
}

export type OverlayStore = ReturnType<typeof createOverlayStore>

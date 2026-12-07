import type { Message } from '@main/services/llm-contracts'
// =============================================================
// Template Calibrate — 套打母版标定(Tier B)
// 样卷留档(files/<taskId>/template/) → 每页四点(CV→AI) →
// AI 版面定位逐题作答区(复用 staged-pipeline 的 locate 纯函数)。
// 标定后全班痕迹位统一走模板坐标,学生卷不再需要自己的四点。
// 方案: docs/research/2026-09-15-overlay-print-annotation-research.md P2
// =============================================================

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { PageQuad } from '@shared/grading-geometry'
import type { GradeAnnotationBox, PaperFile } from '@shared/types'
import { atomicWrite } from '../../utils/atomic-write'
import { errText } from '../../utils/err-text'
import { log } from '../../utils/logger'
import { resolveModel } from '../pi-ai/model-utils'
import { settingsService } from '../settings-service'
import { pdfToPageJpegs } from './archive-import'
import { apiKeyFor, isVisionModel, resolveGradingModelIds } from './grading-pipeline'
import { gradingService } from './grading-service'
import { completeGradingCall } from './llm-call'
import { toAiJpeg } from './media-prep'
import { detectQuadForBuffer } from './page-quad-detect'
import { buildLocatePrompt, parseLocateResponse } from './staged-pipeline'

/** 允许的样卷图片扩展名(与试卷导入一致) */
const ALLOWED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])
/** 样卷页数上限 */
const MAX_TEMPLATE_PAGES = 8
/** 定位输出预算 */
const LOCATE_MAX_TOKENS = 2048

export interface TemplateCalibrateResult {
  located: number
  missing: string[]
  pages: number
  quadsOk: number
}

/**
 * 母版标定: 样卷图片留档 → 四点检测 → AI 逐题定位 → 落库 task.overlayTemplate。
 * 重复标定覆盖旧档(template/ 目录先清)。
 * batch73: 全程纳入任务串行锁 — 文件替换(rm/write)原在锁外,两次标定交错时
 * 后者的 rm 删掉前者已写样卷、前者后落库引用悬空。与删除任务并发同理。
 */
export async function calibrateOverlayTemplate(
  taskId: string,
  imagePaths: string[],
): Promise<TemplateCalibrateResult> {
  return gradingService.runWithTaskLock(taskId, () =>
    calibrateOverlayTemplateInner(taskId, imagePaths),
  )
}

async function calibrateOverlayTemplateInner(
  taskId: string,
  imagePaths: string[],
): Promise<TemplateCalibrateResult> {
  if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
    throw new Error('样卷图片不能为空')
  }
  if (imagePaths.length > MAX_TEMPLATE_PAGES) {
    throw new Error(`样卷最多 ${MAX_TEMPLATE_PAGES} 页`)
  }
  const task = await gradingService.getTask(taskId)
  if (task.rubric.length === 0) throw new Error('量规为空,无法标定母版')

  const ids = resolveGradingModelIds(settingsService.getSettings())
  const model = resolveModel(ids.providerId, ids.modelId)
  if (!model) throw new Error(`批改模型不存在: ${ids.providerId}/${ids.modelId}`)
  if (!isVisionModel(model))
    throw new Error('模型不支持图像输入,请在「模型」页的「批改作业模型」里选一个支持图片的模型')
  const apiKey = apiKeyFor(ids.providerId)
  if (!apiKey) throw new Error(`Provider ${ids.providerId} 未配置 API Key`)

  // 1) 留档: 图片直读;PDF 栅格化为一页一图(展开后页数并入上限)。
  // 防呆: 先把全部输入校验+读入内存,全部通过后才删旧档写新档 —
  // 原实现先 rm 再校验,传非法文件抛错时旧标定已删、库仍引用 → 坐标丢失。
  const destDir = gradingService.templateDirPath(taskId)
  const files: PaperFile[] = []
  const buffers: Buffer[] = []
  const pending: Array<{ storedName: string; buf: Buffer }> = []
  let seq = 0
  for (const p of imagePaths) {
    const ext = path.extname(p).toLowerCase()
    if (ext !== '.pdf' && !ALLOWED_EXTS.has(ext)) {
      throw new Error(`不支持的样卷类型 ${ext}(支持 jpg/png/webp/bmp/pdf)`)
    }
    const stat = await fsp.stat(p)
    if (!stat.isFile()) throw new Error(`不是文件: ${p}`)
    const buf = await fsp.readFile(p)
    const pages: Array<{ buf: Buffer; mime: string; name: string }> =
      ext === '.pdf'
        ? (await pdfToPageJpegs(buf, path.basename(p), MAX_TEMPLATE_PAGES)).map((jpeg, i) => ({
            buf: jpeg,
            mime: 'image/jpeg',
            name: `${path.basename(p).replace(/\.[a-z0-9]+$/i, '')}-p${i + 1}.jpg`,
          }))
        : [
            {
              buf,
              mime:
                ext === '.png'
                  ? 'image/png'
                  : ext === '.webp'
                    ? 'image/webp'
                    : ext === '.bmp'
                      ? 'image/bmp'
                      : 'image/jpeg',
              name: path.basename(p),
            },
          ]
    for (const pg of pages) {
      seq++
      if (seq > MAX_TEMPLATE_PAGES) {
        throw new Error(`样卷最多 ${MAX_TEMPLATE_PAGES} 页(PDF 按展开后页数计)`)
      }
      // 存档名 = 序号 + basename 白名单净化;目标路径必须落在 template/ 内(防穿越)
      const safeName = pg.name.replace(/[^-\w.\u4e00-\u9fff]+/g, '_').slice(-100)
      const storedName = `tpl-${seq}-${safeName}`
      const target = path.resolve(destDir, storedName)
      if (!target.startsWith(destDir + path.sep)) throw new Error('非法样卷文件名')
      pending.push({ storedName, buf: pg.buf })
      files.push({ name: pg.name, storedName, mime: pg.mime, bytes: pg.buf.length })
      buffers.push(pg.buf)
    }
  }
  // 全部校验通过,此时才删旧档写新档
  await fsp.rm(destDir, { recursive: true, force: true })
  await fsp.mkdir(destDir, { recursive: true })
  for (const item of pending) {
    // batch188: 逐页原子写 —— 母版页是套打定位的基准,半份 JPEG 会让该页
    // 定位/裁剪全错(打印错位),而旧实现 fsp.writeFile 是先截断再写。
    await atomicWrite(path.resolve(destDir, item.storedName), item.buf)
  }

  // 2) 每页四点(CV→AI 自动链;失败页存 null 不阻断)
  const quads: Array<PageQuad | null> = []
  let quadsOk = 0
  for (const [i, buf] of buffers.entries()) {
    const r = await detectQuadForBuffer(buf, taskId, true)
    quads.push(r.quad)
    if (r.quad) quadsOk++
    else log('warn', 'grading', `template quad fail: ${taskId}#${i} ${r.error ?? '?'}`)
  }

  // 3) AI 版面定位(整卷一次调用,与 staged-pipeline 同口径;失败回落空,逐题报缺)
  let boxes: Record<string, GradeAnnotationBox> | undefined
  try {
    const parts = await Promise.all(buffers.map((b) => toAiJpeg(b)))
    const content: Array<
      { type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string }
    > = [
      ...parts.map((p) => ({ type: 'image' as const, data: p.data, mimeType: p.mimeType })),
      { type: 'text' as const, text: '请定位每道大题的作答区域,只输出 JSON。' },
    ]
    const messages: Message[] = [{ role: 'user', content, timestamp: Date.now() }]
    const assistant = await completeGradingCall(
      model,
      { systemPrompt: buildLocatePrompt(task.rubric), messages },
      {
        apiKey,
        maxTokens: Math.min(LOCATE_MAX_TOKENS, model.maxTokens || LOCATE_MAX_TOKENS),
        cacheRetention: 'short',
        sessionId: `template:${taskId}`,
      },
    )
    const text = (assistant.content ?? [])
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const located = parseLocateResponse(text, task.rubric)
    if (located.size > 0) boxes = Object.fromEntries(located)
  } catch (err) {
    log('warn', 'grading', `template locate failed: ${errText(err)}`)
  }

  const missing = task.rubric.filter((q) => !boxes?.[q.id]).map((q) => q.title)

  await gradingService.saveOverlayTemplate(
    taskId,
    {
      files,
      quads,
      ...(boxes ? { boxes } : {}),
      calibratedAt: new Date().toISOString(),
    },
    // 全程已持任务锁(runWithTaskLock),落库不再二次加锁(队列非重入)
    { skipLock: true },
  )
  log(
    'info',
    'grading',
    `template calibrated: ${taskId} pages=${files.length} quads=${quadsOk} located=${Object.keys(boxes ?? {}).length}`,
  )
  return {
    located: Object.keys(boxes ?? {}).length,
    missing,
    pages: files.length,
    quadsOk,
  }
}

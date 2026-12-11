// =============================================================
// grading/transcode/transcode-shared — 转码共用的类型与上限 (ADR 0026 第 7 条)
// =============================================================

/** 转出来的一页: JPEG 字节与尺寸 */
export interface TranscodedPage {
  jpeg: Buffer
  width: number
  height: number
}

/** 转出来的 JPEG 质量: 卷面要看得清字, 又不要大到预览卡顿 */
export const TRANSCODE_JPEG_QUALITY = 90
/** 输出长边的上限 (超出才缩) */
export const TRANSCODE_MAX_EDGE = 8192
/** 多页 TIFF 一次最多转多少页 (与 PDF 的页数上限同一个数) */
export const TRANSCODE_MAX_PAGES = 200
/** 一张 HEIC 解码前的像素数上限: 防住伪造尺寸把内存吃光 */
export const HEIC_MAX_PIXELS = 80_000_000
/** 一张 HEIC 解码的超时 (毫秒): 1200 万像素约 2 秒, 4800 万像素估 5–8 秒 */
export const HEIC_DECODE_TIMEOUT_MS = 60_000
/**
 * 解码线程解完之后留多久再收 (毫秒)。留着是为了连着导入一组照片时复用 —— 每张都新起线程的话,
 * 光是「起线程 + 实例化 wasm」就要一两秒 (真包里实测 1200 万像素一张 2.3–3.6 秒, 其中一大半是这一步;
 * 复用线程摊到每张约 1 秒)。到期收掉, wasm 占的内存随线程释放。
 */
export const HEIC_WORKER_IDLE_MS = 20_000
/**
 * 一份 TIFF 转换的超时 (毫秒): 200 页的扫描件约半分钟。sharp 卡住时拦不住它, 但转码是排队的,
 * 不设时限的话这一份会把后面排着的全挡住。
 */
export const TIFF_DECODE_TIMEOUT_MS = 300_000

/** 取错误的第一行当原因 (不带堆栈)——会出现在教师眼前的导入失败提示里 */
export function errorReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split('\n')[0].trim().slice(0, 120)
}
